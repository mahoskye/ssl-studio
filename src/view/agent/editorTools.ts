// What the agent does in the editors: it reads and changes the text that is open, as the person would, and is told what the
// language server makes of it (ADR 0076). Each changed file is kept or undone by the person (`changes`).
import { createStore, flush, snapshot } from "solid-js";
import { room } from "../../shared/contextBudget";
import { namesSaid } from "../../shared/gitStatus";
import { ANSWER_MS, type EditorAnswer, type EditorCall } from "../../shared/editorTools";
import { baseName } from "../../shared/paths";
import { OS } from "../../shared/osWords";
import { formatDiagnosticWithHint } from "../../shared/sslStarterPack";
import { backend, fileExists, on } from "../backend";
import { choose } from "../dialogs";
import { columnFindings } from "../columnCheck";
import { closeReview, currentReviewSync, openReview } from "../editor/Review";
import { languageFor } from "../editor/languages";
import { monaco } from "../editor/monaco";
import { changedRanges } from "../lsp/edits";
import { diagnostics, lspAnswering, session, type Diagnostic } from "../lsp/session";
import { analyzeStrictly } from "../lsp/strict";
import { isAllowedContextPath } from "../plan/assist";
import { isPlanPath } from "../plan/model";
import { referenceSaid } from "../panels/Reference";
import { createFileWithText } from "../project";
import { applyText, canonical, closeTab, boxLeft, boxOpen, commitPendingEdits, documents, fileChangedOnDisk, fileRemoved, folderForPath, historyChanged, isInsideWorkspace, isPathReadOnly, notify, onWorkspaceFullReset, openAtName, openFile, pathChanges, pathInWorkspace, relativeInWorkspace, save, scriptsCameTo, setState, snapshotUnsavedPaths, state, workspaceKey } from "../state";
import { CHANGED_BACK } from "./feed";
import { passageReplaced } from "./logic";
import { listener } from "./listener";
import { agentIsOut, placesIn, someOfAgent, stretches, theirLines, withTheirs } from "./theirLines";
import { agent, budgetNow, doingNow, editorStep, endTurn, notMade, safely, sameStretch, turnInEditors } from "./store";

/** What one reading brings to a small model, in characters. A larger one has room for more (ADR 0073). */
const READ_CHARS = 8_000;
const MAX_HITS = 60;
const MAX_FINDINGS = 12;
/** Files named in one line of an answer. */
const MAX_NAMED = 12;

/** A file the agent changed, until the person has kept or undone it. `before` is null for a file it made. `after` is how it left it. */
export type AgentChange = { path: string; before: string | null; after: string; added: number; removed: number; /** The person has been at the agent's own lines between two of its edits: the two cannot be told apart. */ typed?: true; /** It is saved as it is made, so undoing it is saved too. Not so where the file had unsaved work in it. */ saved?: true; /** What was wrong in the file before the agent, as `problemKey` names it. */ had?: string[]; /** The session of opencode that changed it last. */ by?: string };
export const [changes, setChanges] = createStore({ list: [] as AgentChange[] });
/** The files the agent made, each as it left it: as long as nobody else has changed one, it may write it anew. */
const made = new Map<string, string>();
onWorkspaceFullReset(() => {
	made.clear();
	readSoFar.clear();
	takenBack.clear();
	notWritten.clear();
	lastWritten.clear();
	unstored = false;
	setChanges((s) => void (s.list = []));
});

/** They are kept past a reload, as the unsaved text itself is: without them there would be no way back from it. */
const storedAt = (workspace: string) => `agent.changes.v1:${workspace}`;
const MAX_STORED = 1_000_000;
/** Is stored in place of a list that is too long: it says nothing of what was kept. */
const NOT_STORED = '"not stored"';
/** Whether the list here has changes that are not in the one that is stored: what another tab stores says nothing of those. */
let unstored = false;

function store() {
	const workspace = workspaceKey();
	if (!workspace) return;
	const { list } = snapshot(changes);
	unstored = false;
	try {
		if (!list.length) return localStorage.removeItem(storedAt(workspace));
		const text = JSON.stringify(list);
		if (text.length <= MAX_STORED) return localStorage.setItem(storedAt(workspace), text);
	} catch {
		// There is no room for them.
	}
	// They last as long as the window does.
	unstored = true;
	try {
		localStorage.setItem(storedAt(workspace), NOT_STORED);
	} catch {
		// Nothing can be stored.
	}
}

/** Brings back the changes of the open project that were neither kept nor undone. */
export function restoreChanges() {
	const workspace = workspaceKey();
	if (!workspace || snapshot(changes).list.length) return;
	const kept = readStored(() => localStorage.getItem(storedAt(workspace)));
	if (kept.length) setChanges((s) => void (s.list = kept));
}

/**
 * The same project in another tab of the browser has kept or undone a change, or its agent has made one: that is so here
 * too. A tab that went on with its own list wrote it back over the other's, and offered to undo what was committed. Where
 * the list here could not be stored the other tab knows only a part of it, and what it stores comes beside it.
 */
export function followStoredChanges(): () => void {
	const told = (e: StorageEvent) => {
		const workspace = workspaceKey();
		if (!workspace || e.key !== storedAt(workspace)) return;
		const here = snapshot(changes).list;
		if (e.newValue === NOT_STORED) return void (unstored = here.length > 0);
		const theirs = readStored(() => e.newValue);
		const list = unstored ? [...here, ...theirs.filter(({ path }) => !here.some((c) => c.path === path))] : theirs;
		setChanges((s) => void (s.list = list));
		flush();
		// The marks on the agent's lines go with what was kept, and come with what was made.
		for (const path of new Set([...here, ...list].map((c) => c.path))) mark(path, list.find((c) => c.path === path));
	};
	window.addEventListener("storage", told);
	return () => window.removeEventListener("storage", told);
}

function readStored(stored: () => string | null): AgentChange[] {
	try {
		const kept: unknown = JSON.parse(stored() ?? "[]");
		const sound = (Array.isArray(kept) ? (kept as AgentChange[]) : []).filter((c) => typeof c?.path === "string" && typeof c.after === "string" && (c.before === null || typeof c.before === "string"));
		return sound.map((c) => ({ path: c.path, before: c.before, after: c.after, ...(c.typed ? { typed: true as const } : {}), ...(c.saved ? { saved: true as const } : {}), ...(Array.isArray(c.had) ? { had: c.had.map(String) } : {}), ...(typeof c.by === "string" ? { by: c.by } : {}), ...lineCounts(c.before ?? "", c.after) }));
	} catch {
		// What is stored cannot be read.
		return [];
	}
}

const plain = (text: string) => text.replace(/\r\n/g, "\n");
const linesOf = (text: string) => (text ? plain(text).replace(/\n$/, "").split("\n") : []);
const failed = (text: string): EditorAnswer => ({ text, failed: true });
const isSsl = (path: string) => languageFor(path) === "ssl";

/**
 * Whether a file still has the agent's change, whatever else was typed in it since: it is nearer to how the agent left it
 * than to how it was before. A stash or a discard takes the change out of the file, and a commit does not.
 */
export function stillHas({ before, after }: Pick<AgentChange, "before" | "after">, text: string): boolean {
	const between = (from: string) => {
		const { added, removed } = lineCounts(from, text);
		return added + removed;
	};
	return between(after) < between(before ?? "");
}

/** How many lines came and how many went. Between two very long parts that differ, all of both count. */
export function lineCounts(before: string, after: string): { added: number; removed: number } {
	let [a, b] = [linesOf(before), linesOf(after)];
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	[a, b] = [a.slice(head), b.slice(head)];
	while (a.length && b.length && a.at(-1) === b.at(-1)) a.pop(), b.pop();
	if (a.length * b.length > 4_000_000) return { added: b.length, removed: a.length };
	// The longest run of lines that both have in order: what is not in it came, or went.
	let row = new Uint32Array(b.length + 1);
	for (const line of a) {
		const next = new Uint32Array(b.length + 1);
		for (let n = 0; n < b.length; n++) next[n + 1] = b[n] === line ? row[n]! + 1 : Math.max(row[n + 1]!, next[n]!);
		row = next;
	}
	return { added: b.length - row[b.length]!, removed: a.length - row[b.length]! };
}

/** The file a tool names, or why it cannot have it: outside the project, or one that is kept from the agent. */
function fileNamed(given: unknown): { path: string; rel: string } | string {
	const rel = typeof given === "string" ? given.trim().replace(/\\/g, "/").replace(/^\.\//, "") : "";
	if (!rel) return "Give the file's path in the project.";
	const ws = snapshot(state).workspace;
	const path = canonical(/^([a-z]:|\/)/i.test(rel) ? rel : pathInWorkspace(rel, ws));
	const owner = ws && isInsideWorkspace(path, ws) ? folderForPath(path, ws) : null;
	const said = relativeInWorkspace(path, ws).replace(/\\/g, "/");
	if (!owner || !isAllowedContextPath(owner ? path.slice(owner.path.length).replace(/\\/g, "/").replace(/^\//, "") : said)) return `${rel} is not a file of this project that you can use.`;
	return { path, rel: said };
}

/**
 * The file as the disk spells it. Windows and macOS find `SRC/k.ssl` where `src/K.ssl` is meant, and by that name it
 * would be a second document of the same file. For a new one: the folder it goes in.
 */
async function spelled(path: string): Promise<string> {
	if (documents.has(path)) return path;
	const known = [...((await backend.files().catch(() => null)) ?? []).map(canonical), ...documents.keys()];
	const same = known.includes(path) ? path : known.find((other) => other.toLowerCase() === path.toLowerCase());
	if (same) return same;
	const folder = path.slice(0, path.length - baseName(path).length);
	if (known.some((other) => other.startsWith(folder))) return path;
	const like = known.find((other) => other.toLowerCase().startsWith(folder.toLowerCase()));
	return like ? like.slice(0, folder.length) + baseName(path) : path;
}

/** The files of the project that the agent may use, as it names them. */
async function filesOfProject(): Promise<string[]> {
	return [...new Set([...((await backend.files().catch(() => null)) ?? []), ...documents.keys()].flatMap((path) => {
		const file = fileNamed(canonical(path));
		return typeof file === "string" ? [] : [file.rel];
	}))].toSorted();
}

/** What to say of a path that is no file: what the folder holds, or where the file of that name is. */
async function whatIsThere(rel: string): Promise<string> {
	const files = await filesOfProject();
	const inside = files.filter((path) => path.toLowerCase().startsWith(`${rel.replace(/\/+$/, "").toLowerCase()}/`));
	const more = inside.length > MAX_HITS ? `\nand ${inside.length - MAX_HITS} more` : "";
	if (inside.length) return `${rel} is a folder. It holds:\n${inside.slice(0, MAX_HITS).join("\n")}${more}`;
	const same = files.filter((path) => baseName(path).toLowerCase() === baseName(rel).toLowerCase());
	return same.length ? `There is no text file ${rel}. There is ${same.slice(0, MAX_NAMED).join(", ")}.` : `There is no text file ${rel}, and none of that name in another folder.`;
}

/** The text of a file as the person sees it: from its editor when it has one. */
export async function textOf(path: string): Promise<string | null> {
	const open = documents.get(path);
	if (open && !open.model.isDisposed()) return open.binary ? null : open.model.getValue();
	return backend.read(path).then((file) => (file.binary ? null : file.text), () => null);
}

/** A problem by what it says and not by its line, which moves with each edit. */
const problemKey = (d: { code?: string; message: string }) => `${d.code}|${d.message}`;
/** Stands among what was wrong in a file where the columns could not be looked at: then none of them is called new. */
const COLUMNS_NOT_KNOWN = { code: "unknown-column", message: "" };

/**
 * How long an edit of the agent's waits, in milliseconds: for a language server that works, whose own check gives up after
 * eight seconds, and for one that has fallen silent or for an extra like the columns. A server that ran and read nothing
 * kept the edit from being made at all. And for the person who is typing in a box of the file: the whole answer has a
 * minute (bun/editorTools.ts). (An object, so that a test can shorten the wait.)
 */
export const waits = { server: 9_000, moment: 2_000, typing: 30_000 };
async function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<null>((done) => void (timer = setTimeout(() => done(null), ms)));
	return Promise.race([work.catch(() => null), late]).finally(() => clearTimeout(timer));
}
const fromServer = <T>(work: Promise<T>) => within(lspAnswering() ? waits.server : waits.moment, work);
const columnsIn = (text: string, path: string) => within(waits.moment, columnFindings(text, path));

/** What the language server says of a file that is open here: errors and warnings. Null when it does not say. */
async function findingsIn(path: string): Promise<Diagnostic[] | null> {
	const model = documents.get(path)?.model;
	if (!model || model.isDisposed() || !isSsl(path)) return null;
	return (await fromServer(session.findingsNow(model)))?.filter((d) => d.severity <= 2) ?? null;
}
/** What stands in Problems of a file that is no script. Null where that is not known yet. */
async function problemsOf(path: string): Promise<readonly Diagnostic[] | null> {
	const uri = documents.get(path)?.model.uri.toString() ?? "";
	// Of these two the check comes a moment after they are opened.
	const later = languageFor(path) === "toml" || isPlanPath(path);
	for (const until = performance.now() + waits.moment; later && !diagnostics[uri] && performance.now() < until; ) await new Promise((done) => setTimeout(done, 20));
	flush();
	return diagnostics[uri] ? snapshot(diagnostics)[uri]!.filter((d) => d.severity <= 2) : later ? null : [];
}

/** What is wrong in a file before the agent changes it, as `problemKey` names it: also the columns that its tables do not have. */
async function wrongIn(path: string, text: string): Promise<string[] | undefined> {
	const [found, columns] = await Promise.all([isSsl(path) ? findingsIn(path) : problemsOf(path), columnsIn(text, path)]);
	return found ? [...found, ...(columns ?? [COLUMNS_NOT_KNOWN])].map(problemKey) : undefined;
}

/** The problems a file has now and did not have before the agent changed it. */
export function newProblems(change: AgentChange): readonly Diagnostic[] {
	if (!change.had) return [];
	const had = new Set(change.had);
	const known = (d: Diagnostic) => d.code !== COLUMNS_NOT_KNOWN.code || !had.has(problemKey(COLUMNS_NOT_KNOWN));
	return (diagnostics[monaco.Uri.file(change.path).toString()] ?? []).filter((d) => d.severity <= 2 && !had.has(problemKey(d)) && known(d)).toSorted((a, b) => a.severity - b.severity || a.line - b.line);
}

/** Opens a file at the first problem that came with the agent's change. */
export async function seeProblem(change: AgentChange) {
	const first = newProblems(change)[0];
	if (first) await openAtName(change.path, first.line);
}

/**
 * What is wrong in a text that was not there `before`, for the agent to put right: what the language server finds, and the
 * columns that the project's tables do not have, which it knows nothing of. `had` is what was wrong in the file then:
 * where the server said nothing, what it finds in the project may be old.
 */
async function findingsSaid(path: string, text: string, before?: string, had?: readonly string[]): Promise<string> {
	const ssl = isSsl(path);
	const [now, was, columns, columnsBefore] = await Promise.all([
		ssl ? fromServer(analyzeStrictly(text, baseName(path), before)) : null,
		!ssl || before === undefined || !before.trim() ? null : fromServer(analyzeStrictly(before, baseName(path))),
		columnsIn(text, path),
		before === undefined ? [] : columnsIn(before, path),
	]);
	const silent = ssl && (!now || now.timedOut);
	const old = new Set([...(was?.diagnostics ?? []), ...(columnsBefore ?? [])].map(problemKey).concat(before === undefined ? [] : (had ?? [])));
	const own = silent ? [] : (now?.diagnostics ?? []);
	// Which calls name nothing in the project is only said of the file itself: the text above is checked by itself.
	const alone = new Set(own.map(problemKey));
	const inProject = (silent || (before !== undefined && !had) ? [] : ((await findingsIn(path)) ?? [])).filter((d) => !alone.has(problemKey(d)));
	// Where either text could not be looked at in time, which of them are new is not known.
	const missing = !columns || !columnsBefore ? [] : columns.filter((d) => !old.has(problemKey(d)));
	const found = [...own, ...inProject, ...missing].filter((d) => d.severity <= 2 && !old.has(problemKey(d))).toSorted((a, b) => a.severity - b.severity || a.line - b.line);
	const unanswered = "The language server did not answer, so this is not checked.";
	if (!found.length) return silent ? unanswered : !ssl ? "" : before === undefined ? "The language server finds nothing wrong." : "The language server finds nothing new.";
	const since = before === undefined ? "" : " since this change";
	// The tables are not the server's to know, so where a column is missing the list is not called its own.
	return [...(silent ? [unanswered] : []), missing.length ? `Found${since}:` : `The language server finds${since}:`, ...found.slice(0, MAX_FINDINGS).map((d) => `- ${formatDiagnosticWithHint(d)}`), ...(found.length > MAX_FINDINGS ? [`- and ${found.length - MAX_FINDINGS} more`] : [])].join("\n");
}

/** The marks on the lines that the agent changed, by file. They stay with their lines while the person types. */
const marks = new Map<string, string[]>();
/** Where the agent's lines stand in a text that somebody may have gone on with since: what they wrote there is not among them. */
function linesOfAgent({ before, after }: Pick<AgentChange, "before" | "after">, now: string): [number, number][] {
	const left = linesOf(after);
	const places = placesIn(left, linesOf(now));
	const found: [number, number][] = [];
	for (const [first, last] of changedRanges(linesOf(before ?? ""), left)) {
		for (let line = first; line <= last; line++) {
			const at = places[line] ?? -1;
			if (at < 0) continue;
			const open = found.at(-1);
			if (open && open[1] === at - 1) open[1] = at;
			else found.push([at, at]);
		}
	}
	return found;
}
export function mark(path: string, change?: Pick<AgentChange, "before" | "after">) {
	const model = documents.get(path)?.model;
	if (!model || model.isDisposed()) return void marks.delete(path);
	const ids = model.deltaDecorations(
		marks.get(path) ?? [],
		(change ? linesOfAgent(change, model.getValue()) : []).map(([first, last]) => ({
			range: new monaco.Range(first + 1, 1, last + 1, 1),
			options: { isWholeLine: true, className: "agent-changed-line", description: "changed by the agent" },
		})),
	);
	if (ids.length) marks.set(path, ids);
	else marks.delete(path);
}

/** Notes what the agent has made of a file. Gives the text before it, in which what the person wrote since is now as well. */
function record(path: string, before: string | null, after: string, found = before, saved = false, problems?: string[]): string | null {
	if (before === null || made.has(path)) made.set(path, after);
	// Changed again since it was undone: it is not as it was any more.
	takenBack.delete(path);
	const by = listening?.session;
	let was = before;
	setChanges((s) => {
		const had = s.list.find((c) => c.path === path);
		// What the person typed since the last edit is not the agent's: it goes into the text before it as well (ADR 0106).
		if (had && found !== null && plain(found) !== plain(had.after)) {
			const theirs = had.before === null || had.typed ? null : withTheirs(had.before, had.after, found);
			if (theirs !== null) had.before = theirs;
			// Stashed, or taken out by hand: what was there before is gone as well, and the agent begins anew.
			else if (had.before !== null && (plain(found) === plain(had.before) || agentIsOut(had.before, had.after, found))) {
				had.before = found;
				delete had.typed;
				if (!diskHasOf(path, had)) delete had.saved, lastWritten.delete(path);
			} else had.typed = true;
		}
		if (had) was = had.before;
		if (had) Object.assign(had, { after, ...(by ? { by } : {}), ...(saved ? { saved: true } : {}), ...lineCounts(had.before ?? "", after) });
		else s.list.push({ path, before, after, ...(by ? { by } : {}), ...(saved ? { saved: true as const } : {}), ...(problems ? { had: problems } : {}), ...lineCounts(before ?? "", after) });
		// Changed and changed back: there is nothing left to keep.
		s.list = s.list.filter((c) => c.before === null || plain(c.before) !== plain(c.after));
	});
	flush();
	store();
	mark(path, snapshot(changes).list.find((c) => c.path === path));
	return was;
}

/** The agent's text of a file as it was last written to the disk, and the one before the agent then. */
const lastWritten = new Map<string, { before: string; after: string }>();
/** Whether the disk has something of the agent's change, where the editor has it no more or has it otherwise. */
const diskHasOf = (path: string, change: { before: string | null; after: string }) => {
	const [disk, last] = [documents.get(path)?.savedText, lastWritten.get(path)];
	return disk !== undefined && (someOfAgent(change.before ?? "", change.after, disk) || (last !== undefined && someOfAgent(last.before, last.after, disk)));
};
/** The saves of the agent's that are under way, by file. */
const saving = new Map<string, Promise<unknown>>();
/** Texts of the agent's that could not be saved, by file, and what the disk had. An editor that still has one holds nothing of the person's. */
const notWritten = new Map<string, { text: string; disk: string }>();
/** Whether a file holds something that the person has typed and not saved. */
const unsavedOfTheirs = (path: string, now: string) => {
	const own = notWritten.get(path);
	return Boolean(snapshot(state).dirty[path]) && !(own?.text === plain(now) && own.disk === documents.get(path)?.savedText);
};

/**
 * Puts a text of the agent's in the file's editor and saves it, so that a command in the terminal, Git and everything
 * else outside the editor has what is on the screen (ADR 0081). A file with unsaved work of the person's is left for
 * them to save: that is said, as is a save that failed. Local history gets the file as it was before the first edit,
 * and as it is when it is kept: a version for each of some eighty edits would push out the person's own.
 */
async function putIn(path: string, text: string, now: string, problems?: string[]): Promise<{ after: string; why?: string } | null> {
	const had = snapshot(changes).list.find((c) => c.path === path);
	const saves = !unsavedOfTheirs(path, now);
	if (saves && !had?.saved) await backend.historyKeep(path, undefined, "save").catch(() => {});
	const doc = documents.get(path);
	if (!doc || doc.model.isDisposed() || doc.model.getValue() !== now) return null;
	if (!applyText(path, text)) return null;
	const after = doc.model.getValue();
	notWritten.delete(path);
	const before = record(path, had ? had.before : now, after, now, false, problems);
	if (!saves) return { after, why: UNSAVED };
	let why = "";
	// "Format on save" may have a hand in it. What the person types meanwhile is neither saved nor taken for the agent's.
	let written = after;
	const disk = doc.savedText;
	// The file may get another name while it is being saved, and its change may be kept.
	let at = path;
	const follow = (rename: (path: string) => string) => void (at = rename(at));
	const listed = () => snapshot(changes).list.some((c) => c.path === at);
	const asked = listed();
	pathChanges.renamed.add(follow);
	const underWay = save(path, { passing: true, untouched: true, writes: (text) => void (written = text), unasked: (because) => void (why = because) });
	saving.set(path, underWay);
	const saved = await underWay.finally(() => (saving.delete(path), pathChanges.renamed.delete(follow)));
	if (!saved) notWritten.set(at, { text: plain(written), disk });
	// Kept while it was being saved: it is not asked about again.
	const kept = asked && !listed();
	if (kept) versionKept(at);
	else if (saved) lastWritten.set(at, { before: before ?? "", after: written });
	if (!kept && (saved || plain(written) !== plain(after))) record(at, before, written, after, Boolean(saved));
	return { after: written, ...(saved ? {} : { why: why || "the save failed" }) };
}
const UNSAVED = "it has changes of the user's that are not saved";

const countsSaid = ({ added, removed }: { added: number; removed: number }) => `+${added} −${removed}`;

/** The edit that a passage and what comes for it make in a text, or why there is none. The margins may differ, where the place is as clear. */
function edited(text: string, old: string, put: string): { text: string } | string {
	const [ours, from, to] = [plain(text), plain(old), plain(put)];
	if (!ours.trim()) return { text: to };
	if (!from.trim()) return "old_text is empty. Give the passage that changes, or lines beside the place where new ones go.";
	const times = ours.split(from).length - 1;
	if (times > 1) return `old_text stands in the file ${times} times. Bring more of the lines around the one you mean.`;
	const next = times ? ours.replace(from, () => to) : passageReplaced(ours, from, to);
	if (typeof next === "number" && next > 1) return `old_text stands in the file ${next} times, margins aside. Bring more of the lines around the one you mean.`;
	if (typeof next === "number") return "old_text does not stand in the file so. Read the file again and copy the passage as it is.";
	return next === ours ? "That changes nothing: old_text and new_text are the same." : { text: text.includes("\r\n") ? next.replace(/\n/g, "\r\n") : next };
}

/** The edits of one file are one line of the conversation, until the agent says something: what they come to, as the list of changed files counts it. */
const changing = new Map<string, { id: number; from: string | null }>();
function stepOn(rel: string, now: string, after: string) {
	const was = changing.get(rel);
	const before = was && sameStretch(was.id) ? was : undefined;
	const from = before ? before.from : now;
	// A file made just now is new, whatever was put right in it since.
	const id = editorStep(changeSaid(rel, from, after), "change", before?.id);
	if (id !== undefined) changing.set(rel, { id, from });
}

/** What became of a file: from the text it had to the one it has, and not the sum of the edits on the way there. */
export const changeSaid = (rel: string, from: string | null, after: string) =>
	from === null ? `Created ${short(rel)}  +${linesOf(after).length}` : plain(from) === plain(after) ? `Changed ${short(rel)}${CHANGED_BACK}` : `Changed ${short(rel)}  ${countsSaid(lineCounts(from, after))}`;

/** A file's folder and name: what tells it apart in a narrow panel. */
const short = (rel: string) => rel.split("/").slice(-2).join("/");

const hasTab = (path: string) => snapshot(state).groups.some((group) => group.tabs.includes(path));

const STOPPED = "The user stopped this.";
/** What the person has changed in the files of this turn since the agent saw them. */
let hand = theirLines();
/**
 * The next question may ask for anything, also for what the person wrote. What is open goes by the text it has now: what
 * the person changes there before the agent first looks at it is theirs as well.
 */
export function newTurn() {
	hand = theirLines();
	readSoFar.clear();
	for (const [path, { binary, model }] of documents) if (!binary && !model.isDisposed()) hand.left(path, model.getValue());
}
/** Which lines of a file the agent has read, and of which text: one it knows the whole of it may write anew (ADR 0107). */
const readSoFar = new Map<string, { text: string; lines: Set<number> }>();
const LOST_SHOWN = 12;
const linesIn = (text: string) => plain(text).replace(/\n$/, "").split("\n").length;
function hasRead(path: string, text: string, from: number, until: number) {
	const had = readSoFar.get(path);
	const now = had?.text === plain(text) ? had : { text: plain(text), lines: new Set<number>() };
	for (let line = from; line < until; line++) now.lines.add(line);
	readSoFar.set(path, now);
}
/** Which lines it knows once a text is another one: what it put there itself, and of what a save laid out anew only what it knew before. */
function knownOn(known: ReadonlySet<number>, before: string, after: string, byAgent: boolean): Set<number> {
	const [was, is] = [linesOf(before), linesOf(after)];
	const unknown = new Set<number>();
	placesIn(was, is).forEach((place, at) => void (place >= 0 && !known.has(at + 1) && unknown.add(place + 1)));
	for (const { at, gone, to, came } of byAgent ? [] : stretches(was, is)) {
		if (was.slice(at, at + gone).every((_, i) => known.has(at + i + 1))) continue;
		for (let line = 1; line <= came; line++) unknown.add(to + line);
	}
	return new Set(is.flatMap((_, at) => (unknown.has(at + 1) ? [] : [at + 1])));
}
/** Which lines of a text written anew are nowhere in the new one: one that only moved is not lost. */
function lostSaid(before: string, after: string): string {
	const left = new Map<string, number>();
	for (const line of plain(after).split("\n")) left.set(line.trim(), (left.get(line.trim()) ?? 0) + 1);
	const lost = plain(before).split("\n").map((line) => line.trim()).filter((line) => {
		const had = left.get(line) ?? 0;
		left.set(line, had - 1);
		return line && had < 1;
	});
	if (!lost.length) return "Written anew: every line it had is still in it.";
	return `Written anew. ${lost.length} ${lost.length === 1 ? "line" : "lines"} it had ${lost.length === 1 ? "is" : "are"} not in it any more:\n${lost.slice(0, LOST_SHOWN).map((line) => `- ${line.slice(0, 160)}`).join("\n")}${lost.length > LOST_SHOWN ? `\n- and ${lost.length - LOST_SHOWN} more` : ""}\nIf one of them should have stayed, put it back with edit.`;
}
/** What of a text the agent has not read, for it to read all of that at once. Nothing where it knows it all. */
function unreadSaid(path: string, text: string): string {
	if (!text.trim()) return "";
	const known = readSoFar.get(path);
	if (known?.text !== plain(text)) return "read the whole of it first: you have not read it as it is now";
	const lines = plain(text).split("\n");
	const missing: [number, number][] = [];
	for (let line = 1; line <= linesIn(text); line++) {
		if (known.lines.has(line)) continue;
		// No reading shows it to its end.
		if (lines[line - 1]!.length > room(READ_CHARS, budgetNow())) return `you would have to know all of it, and line ${line} is too long to be shown to you: change this file with edit`;
		if (missing.at(-1)?.[1] === line - 1) missing.at(-1)![1] = line;
		else missing.push([line, line]);
	}
	if (!missing.length) return "";
	const said = missing.slice(0, MAX_NAMED).map(([first, last]) => (first === last ? `${first}` : `${first}-${last}`));
	return `read the whole of it first: you have not read ${missing.length === 1 && missing[0]![0] === missing[0]![1] ? "line" : "lines"} ${said.join(", ")}${missing.length > said.length ? ` and ${missing.length - said.length} more places` : ""}`;
}
/** A text that went along with the question: the agent is told that it need not read it, so it counts as read. */
export const wentAlong = (path: string, text: string) => hasRead(path, text, 1, linesIn(text) + 1);
/** Why a file that the person took away or renamed in this turn is not to be had by its old name. */
const goneSaid = (path: string, rel: string) => {
	const to = hand.nameNow(path);
	return to ? `The user has renamed ${rel} while you work: it is ${relativeInWorkspace(to).replace(/\\/g, "/")} now.` : hand.knows(path) ? `The user has taken ${rel} away while you work, and wants it so.` : "";
};
/** The person is typing in an editor: another file in front of it would get the rest of the word. */
const typing = () => {
	const at = document.activeElement;
	// In a script, a document, a table's cell, the terminal or a box: anywhere but where the agent is asked.
	return Boolean(at?.closest?.(".monaco-editor, .cm-editor, .xterm, input, textarea, [contenteditable='true']")) && !at?.closest?.('[data-panel="agent"]');
};

/** Carries out one call of the agent. `wanted` says whether its turn is still the one that is out. */
export async function runEditorTool({ name, args }: Pick<EditorCall, "name" | "args">, wanted: () => boolean = () => true, came = performance.now()): Promise<EditorAnswer> {
	if (name === "search") {
		const sought = typeof args.text === "string" ? args.text.trim() : "";
		if (!sought) return failed("Give the text to look for.");
		const unsaved = snapshotUnsavedPaths().flatMap((path) => {
			const doc = documents.get(path);
			return doc && !doc.binary && !doc.model.isDisposed() ? [{ path, text: doc.model.getValue() }] : [];
		});
		const [{ hits, timedOut }, files] = await Promise.all([backend.searchScan(sought, {}, unsaved), filesOfProject()]);
		// A file is looked for by its name as well: told that nothing has it, a model doubts the file it has just made.
		const named = files.filter((rel) => rel.toLowerCase().includes(sought.replace(/\\/g, "/").toLowerCase()));
		// A line that has it more than once is one line of the answer: a row of test data came twice and three times. Of a
		// long one each hit brings another piece, so it goes by the line's number.
		const byLine = new Map<string, string>();
		for (const hit of hits) {
			const file = fileNamed(hit.path);
			const at = typeof file === "string" ? "" : `${file.rel}:${hit.line}`;
			if (at && !byLine.has(at)) byLine.set(at, `${at}: ${hit.text.trim().slice(0, 200)}`);
		}
		const shown = [...byLine.values()];
		editorStep(`Looked for “${sought.slice(0, 60)}”: ${shown.length} ${shown.length === 1 ? "line" : "lines"}`, "search");
		return { text: [...(named.length ? [`Files with that name: ${named.slice(0, MAX_NAMED).join(", ")}${named.length > MAX_NAMED ? ` and ${named.length - MAX_NAMED} more` : ""}`] : []), ...(shown.length ? shown.slice(0, MAX_HITS) : [named.length ? "No file has it in its text." : "Nothing in the project has it. If it is a part of SSL itself, look it up with editor_reference."]), ...(shown.length > MAX_HITS ? [`and ${shown.length - MAX_HITS} more lines`] : []), ...(timedOut ? ["The search ran out of time: there may be more."] : [])].join("\n") };
	}
	if (name === "reference") {
		const sought = typeof args.text === "string" ? args.text.trim() : "";
		if (!sought) return failed("Give a name of SSL, or what you look for.");
		const { text, found } = await referenceSaid(sought, snapshot(state).workspace?.root ?? "", room(READ_CHARS, budgetNow()));
		editorStep(`Looked up “${sought.slice(0, 60)}” in the reference: ${found || "nothing"}`, "reference");
		return { text };
	}
	const file = fileNamed(args.path);
	if (typeof file === "string") return failed(file);
	const path = await spelled(file.path);
	const rel = relativeInWorkspace(path).replace(/\\/g, "/");
	// The line or cell that somebody is typing in stays theirs until they leave it.
	if ((name === "edit" || name === "create") && documents.has(path) && boxOpen(path)) {
		doingNow(`Waiting until you leave the line or cell you are typing in (${baseName(path)})…`);
		// Counted from when the call came: of several that wait one after another, the last had no time left to be answered in.
		const left = await boxLeft(path, () => wanted() && performance.now() - came < waits.typing);
		doingNow("");
		if (!left) {
			if (!wanted()) return failed(STOPPED);
			notMade(short(rel));
			return { ...failed(`NOT CHANGED: the person is typing in ${rel} at this moment. The file is as it was. Go on with something else and make this change after it. If it still cannot be made, tell the person that ${rel} is not changed yet, and why.`), later: true };
		}
		await fileChangedOnDisk(path, { treeAfter: true });
	}
	if (name === "create") {
		if (typeof args.text !== "string" || !args.text.trim()) return failed("Give the whole text of the file.");
		if (isPathReadOnly(path)) return failed(`${rel} is in a folder that is read-only here.`);
		const text = `${plain(args.text).trimEnd()}\n`;
		if (documents.has(path) || (await fileExists(path))) {
			// Its own draft, which nobody has touched since: written anew, with the way back that it had.
			const draft = made.get(path) ?? snapshot(changes).list.find((c) => c.path === path && c.before === null)?.after;
			const now = await textOf(path);
			if (now !== null) hand.found(path, now);
			const own = draft !== undefined && now !== null && plain(now) === plain(draft);
			if (now === null) return failed(`${rel} is there already, and is not a text.`);
			// Somebody else's: written anew only by who knows what stands in it.
			const missing = own ? "" : unreadSaid(path, now);
			if (missing) return failed(`${rel} is there already. To change a part of it, use edit. To write it anew, ${missing}.`);
			if (plain(now) === text) return failed(`${rel} has that text already.`);
			const theirs = hand.refusal(path, text);
			if (theirs) return failed(theirs);
			const anew = await changeTo(path, rel, now, now.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text, wanted, ...(own ? ([null] as const) : []));
			if (own || anew.failed) return anew;
			return { text: `${anew.text}\n${lostSaid(now, (await textOf(path)) ?? text)}` };
		}
		const gone = goneSaid(path, rel);
		if (gone) return failed(`${gone} It was not made again. If what was asked for cannot be done so, say that in your answer.`);
		if (!wanted()) return failed(STOPPED);
		if (!(await createFileWithText(path, text))) return failed(`${rel} was not created.`);
		void scriptsCameTo(path, path, "file");
		setState((s) => void (s.treeVersion += 1));
		// One of the name that the person has taken away meanwhile was another file: it is not what this one goes back to.
		letGo(path);
		await openFile(path, { keep: true, ...(typing() ? { behind: true } : { quiet: true }) });
		record(path, null, text, null, true, []);
		hand.left(path, text);
		const added = linesOf(text).length;
		const id = editorStep(`Created ${short(rel)}  +${added}`, "change");
		if (id !== undefined) changing.set(rel, { id, from: null });
		return { text: `Created ${rel}.\n${await findingsSaid(path, text)}`.trim() };
	}
	const text = await textOf(path);
	if (text === null) return failed(goneSaid(path, rel) || (await whatIsThere(rel)));
	hand.found(path, text);
	if (name === "check") {
		editorStep(`Checked ${short(rel)}`, "check");
		return { text: (await findingsSaid(path, text)) || "The language server checks SSL files only." };
	}
	if (name === "read") {
		const lines = plain(text).split("\n");
		if (text && Number(args.from) > lines.length) return failed(`${rel} has ${lines.length} lines.`);
		if (Number(args.to) >= 1 && Number(args.from) > Number(args.to)) return failed(`There is nothing from line ${args.from} to ${args.to}: from is the first line to read, to the last.`);
		const [from, to] = [Math.max(1, Math.trunc(Number(args.from)) || 1), Math.min(lines.length, Math.trunc(Number(args.to)) || lines.length)];
		const most = room(READ_CHARS, budgetNow());
		const out: string[] = [];
		let used = 0;
		let at = from;
		// A line longer than a whole part is not shown to its end, and has not been read.
		let cut = 0;
		for (; at <= to && used < most; at++) {
			const line = lines[at - 1]!;
			const left = most - used;
			// One that does not fit any more begins the next part: shown by half, it would have to be read again.
			if (line.length > left && at > from) break;
			if (line.length > left) cut = at;
			out.push(`${at}\t${line.length > left ? `${line.slice(0, left)} (the rest of this line is not shown)` : line}`);
			used += line.length + 8;
		}
		if (at <= to) out.push(`(lines ${at} to ${to} are not shown: read them with from ${at})`);
		hasRead(path, text, from, cut || at);
		editorStep(`Read ${short(rel)}${from > 1 || at <= lines.length ? `, lines ${from}-${at - 1}` : ""}`, "read");
		const theirs = hand.said(path);
		return { text: (out.join("\n") || "The file is empty.") + (theirs && `\n\n${theirs}`) };
	}
	if (isPathReadOnly(path)) return failed(`${rel} is in a folder that is read-only here.`);
	const next = edited(text, String(args.old_text ?? ""), String(args.new_text ?? ""));
	if (typeof next === "string") return failed(next);
	const theirs = hand.refusal(path, next.text);
	if (theirs) return failed(theirs);
	return changeTo(path, rel, text, next.text, wanted);
}

/** Changes a file from the text it has `now` to another one, in its editor: there the person sees it and can take it back. */
async function changeTo(path: string, rel: string, now: string, next: string, wanted: () => boolean, against?: null): Promise<EditorAnswer> {
	if (!documents.has(path) || !hasTab(path)) await openFile(path, { keep: true, behind: true });
	const doc = documents.get(path);
	if (!doc || doc.model.isDisposed()) return failed(`${rel} could not be opened in an editor, so it was not changed.`);
	if (doc.model.getValue() !== now) return failed(`${rel} was changed by the user just now. Read it again.`);
	const listed = snapshot(changes).list.find((c) => c.path === path);
	const before = listed?.before;
	const problems = listed ? listed.had : await wrongIn(path, now);
	// Stop may have come while the file was opened or looked at: nothing is changed after it.
	if (!wanted()) return failed(STOPPED);
	const known = readSoFar.get(path);
	const put = await putIn(path, next, now, problems);
	if (!put) return failed(`${rel} could not be changed. Read it again.`);
	notMade(short(rel), false);
	// What it changed itself it knows as well, and of the rest what it knew before.
	if (known?.text === plain(now)) readSoFar.set(path, { text: plain(put.after), lines: knownOn(knownOn(known.lines, now, next, true), next, put.after, false) });
	stepOn(rel, now, put.after);
	hand.left(path, put.after);
	// All that is wrong in a file the agent made is its own: nothing of it was there before.
	const found = await findingsSaid(path, put.after, before === null || against === null ? undefined : (before ?? now), problems);
	const formatted = !put.why && plain(put.after) !== plain(next) ? " It was formatted as it was saved: read it before you change it again." : "";
	return { text: `Changed ${rel}.${put.why ? ` It is not saved, so nothing that runs has this change yet: ${put.why}.` : formatted}\n${found}`.trim() };
}

let listening: ({ turn: object; session: string } & ReturnType<typeof listener>) | null = null;

/** One at a time and in order: the second edit of a file is of the text the first one left. */
let last: Promise<unknown> = Promise.resolve();
on("agent", ({ type, data }) => {
	if (type !== "editor.call") return;
	const call = data as EditorCall;
	const turn = turnInEditors(call.sessionID);
	// Another window's question: that one answers.
	if (!turn) return;
	const came = performance.now();
	// Nobody hears the answer of one that took too long: the agent was told that it failed, so nothing is changed by it.
	const wanted = () => turnInEditors(call.sessionID) === turn && performance.now() - came < ANSWER_MS;
	last = last.then(async () => {
		if (listening?.turn !== turn) listening = { turn, session: call.sessionID ?? "", ...listener(endTurn) };
		const answer = !wanted() ? failed(STOPPED) : (listening.refusal(call) ?? listening.hear(call, await runEditorTool(call, wanted, came).catch((e) => failed(String(e?.message ?? e)))));
		await backend.agent("editorAnswer", [{ id: call.id, ...answer }]).catch(() => {});
	});
});

const comparison = (path: string) => `What the agent changed: ${relativeInWorkspace(path)}`;

/**
 * Asks before a commit takes files that the agent is in the middle of: nothing in Source control said that it was still
 * at work, and what it took back or left half done went along (ADR 0094). Says whether to go on.
 */
export async function agentDoneWith(files: readonly string[]): Promise<boolean> {
	const { busy, elsewhere } = snapshot(agent);
	const its = new Set(snapshot(changes).list.map((c) => canonical(c.path)));
	const open = busy && !elsewhere ? files.filter((path) => its.has(canonical(path))) : [];
	if (!open.length) return true;
	const NOW = "Commit now";
	return (await choose(`The agent is still at work and may change ${namesSaid(open)} again. Commit ${open.length === 1 ? "it as it is" : "them as they are"}?`, [NOW])) === NOW;
}

/** The file as it is gets its version in local history. */
const versionKept = (path: string) => void backend.historyKeep(path, undefined, "save").then(() => historyChanged.fire(path), () => {});

/** The change is not in the list any more, whatever became of it. */
export const letGo = (path: string) => {
	// There is nothing left to compare.
	if (currentReviewSync()?.title === comparison(path)) closeReview();
	lastWritten.delete(path);
	setChanges((s) => void (s.list = s.list.filter((c) => c.path !== path)));
	flush();
	store();
	mark(path);
};

/** The change stays, and is no longer asked about. What was saved on the way has its version in local history from here. */
export function keepChanges(paths = snapshot(changes).list.map((c) => c.path)) {
	for (const path of paths) {
		if (snapshot(changes).list.find((c) => c.path === path)?.saved) versionKept(path);
		letGo(path);
	}
}

pathChanges.renamed.add((rename) => {
	hand.moved(rename);
	for (const [path, session] of [...takenBack]) if (rename(path) !== path) takenBack.delete(path), takenBack.set(rename(path), session);
	const follow = <T>(known: Map<string, T>) => {
		for (const [path, what] of [...known]) if (rename(path) !== path) known.delete(path), known.set(rename(path), what);
	};
	follow(made), follow(notWritten), follow(lastWritten), follow(readSoFar);
	const { list } = snapshot(changes);
	if (!list.some((c) => rename(c.path) !== c.path)) return;
	for (const [path, ids] of [...marks]) if (rename(path) !== path) marks.delete(path), marks.set(rename(path), ids);
	setChanges((s) => {
		for (const c of s.list) c.path = rename(c.path);
	});
	flush();
	store();
});

/** What was undone and not told yet, with the session that had changed it: the agent has only seen itself change it. */
const takenBack = new Map<string, { session: string }>();
/** The files the next question in this session has to name as undone, and what says that it did: one that failed did not. */
export function takenBackIn(session: string | null): { files: string[]; told: () => void } {
	const these = [...takenBack].filter(([, by]) => by.session === session);
	return {
		files: these.map(([path]) => relativeInWorkspace(path).replace(/\\/g, "/")),
		// By what is held of it: the file may have another name by now, or have been undone once more.
		told: () => {
			const told = new Set(these.map(([, by]) => by));
			for (const [path, by] of [...takenBack]) if (told.has(by)) takenBack.delete(path);
		},
	};
}

/** Puts files back as they were before the agent. What the person has typed there since goes too, so that is asked. */
export async function undoChanges(paths = snapshot(changes).list.map((c) => c.path)) {
	const back: string[] = [];
	const rid: string[] = [];
	const gone: string[] = [];
	/** What the disk still has of the agent's: a file with unsaved work of the person's in it, or one that could not be saved. */
	const unsaved: string[] = [];
	const onDisk = (path: string, change: AgentChange) => Boolean(snapshot(state).dirty[path]) && diskHasOf(path, change);
	const NOT_SAVED = "is not saved: the file on the disk still has the agent's change";
	const undo = async (path: string) => {
		// Until it is written it cannot be told what the disk has.
		await saving.get(path)?.catch(() => {});
		const change = snapshot(changes).list.find((c) => c.path === path);
		if (!change) return;
		if (documents.has(path)) commitPendingEdits(path);
		const now = await textOf(path);
		if (now === null) {
			notify(`${baseName(path)} is not there any more, so there is nothing to undo.`);
			return letGo(path);
		}
		// Stashed or discarded meanwhile, say.
		if (change.before !== null && plain(now) === plain(change.before)) {
			notify(`${baseName(path)} is as before the agent already${onDisk(path, change) ? `, and ${NOT_SAVED}` : ""}.`);
			return letGo(path);
		}
		// What the person typed beside the agent's lines stays. Where the two cannot be told apart, all of it goes or nothing.
		const apart = change.before === null || change.typed ? null : withTheirs(change.before, change.after, now);
		// A stash took it out, and with it what the person had saved beside it: nothing of that is put back.
		if (apart === null && change.before !== null && agentIsOut(change.before, change.after, now)) {
			notify(`The agent's change is not in ${baseName(path)} any more, so there is nothing to undo.${onDisk(path, change) ? ` ${baseName(path)} ${NOT_SAVED}.` : ""}`);
			return letGo(path);
		}
		const without = apart ?? change.before;
		// What the person has not saved yet they save themselves.
		const theirs = unsavedOfTheirs(path, now);
		if (apart === null && (change.typed || plain(now) !== plain(change.after))) {
			const anyway = change.before === null ? OS.moveToBin : "Undo all of it";
			if ((await choose(`${baseName(path)} was changed after the agent's edit. Undoing takes those changes away too.`, [anyway], { danger: anyway })) !== anyway) return;
		}
		if (without === null) {
			await backend.trash(path);
			made.delete(path);
			// Nothing of it is to be kept, saved or not.
			for (let group = snapshot(state).groups.length - 1; group >= 0; group--) {
				if (snapshot(state).groups[group]?.tabs.includes(path)) await closeTab(path, group, { discard: true, pinned: true });
			}
			fileRemoved(path);
			setState((s) => void (s.treeVersion += 1));
		} else {
			if (!documents.has(path)) await openFile(path, { keep: true, behind: true });
			if (!applyText(path, without)) {
				notify(`${baseName(path)} could not be put back: it is not open in an editor.`, "error");
				return;
			}
			// The file has the agent's change, so it gets the way back too.
			if (!theirs) await save(path, { format: false, untouched: true });
			if (onDisk(path, change)) unsaved.push(path);
			notWritten.delete(path);
		}
		letGo(path);
		(change.before === null ? gone : without !== null && plain(without) !== plain(change.before) ? rid : back).push(path);
		if (change.by) takenBack.set(path, { session: change.by });
	};
	// One that cannot be undone keeps none of the others from it, nor from being said.
	for (const path of paths) await undo(path).catch((e) => notify(`${baseName(path)} was not undone: ${String(e?.message ?? e)}`, "error"));
	if (!back.length && !rid.length && !gone.length) return;
	const said = [back.length ? `${namesSaid(back)} ${back.length === 1 ? "is" : "are"} as before the agent` : "", rid.length ? `The agent's change is out of ${namesSaid(rid)}, and what you typed there stays` : "", gone.length ? `${namesSaid(gone)} ${gone.length === 1 ? "is" : "are"} gone again` : "", unsaved.length ? `${namesSaid(unsaved)} ${unsaved.length === 1 ? NOT_SAVED : "are not saved: the files on the disk still have the agent's change"}` : ""];
	notify(`${said.filter(Boolean).join(". ")}.`);
}

/** The file before the agent beside what it is now. */
export async function seeChange(path: string) {
	const change = snapshot(changes).list.find((c) => c.path === path);
	const now = change && (await textOf(path));
	if (!change || now === null || now === undefined) return;
	await openReview({
		title: comparison(path),
		path,
		// What the person typed beside it stands on both sides: it is no change of the agent's.
		original: change.before === null ? "" : ((change.typed ? null : withTheirs(change.before, change.after, now)) ?? change.before),
		proposed: now,
		language: languageFor(path),
		compare: { left: "Before the agent", right: "Now" },
		opensFile: true,
		replaceable: true,
		onAccept: () => {},
	});
}

export const keep = (paths?: string[]) => safely("Could not keep the change", () => keepChanges(paths));
export const undo = (paths?: string[]) => safely("Could not undo the change", () => undoChanges(paths));
export const see = (path: string) => void safely("Could not open the comparison", () => seeChange(path));
export { countsSaid };
