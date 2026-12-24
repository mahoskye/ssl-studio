// What the agent does in the editors: it reads and changes the text that is open, as the person would, and is told what the
// language server makes of it (ADR 0076). Each changed file is kept or undone by the person (`changes`).
import { createStore, flush, snapshot } from "solid-js";
import { room } from "../../shared/contextBudget";
import type { EditorAnswer, EditorCall } from "../../shared/editorTools";
import { baseName } from "../../shared/paths";
import { OS } from "../../shared/osWords";
import { formatDiagnosticWithHint } from "../../shared/sslStarterPack";
import { backend, fileExists, on } from "../backend";
import { choose } from "../dialogs";
import { closeReview, currentReviewSync, openReview } from "../editor/Review";
import { languageFor } from "../editor/languages";
import { monaco } from "../editor/monaco";
import { changedRanges } from "../lsp/edits";
import { analyzeStrictly } from "../lsp/strict";
import { isAllowedContextPath } from "../plan/assist";
import { referenceSaid } from "../panels/Reference";
import { createFileWithText } from "../project";
import { applyText, canonical, closeTab, commitPendingEdits, documents, fileRemoved, folderForPath, isInsideWorkspace, isPathReadOnly, notify, onWorkspaceFullReset, openFile, pathChanges, pathInWorkspace, relativeInWorkspace, scriptsCameTo, setState, snapshotUnsavedPaths, state, workspaceKey } from "../state";
import { passageReplaced } from "./logic";
import { agent, budgetNow, editorStep, safely, turnInEditors } from "./store";

/** What one reading brings to a small model, in characters. A larger one has room for more (ADR 0073). */
const READ_CHARS = 8_000;
const MAX_HITS = 60;
const MAX_FINDINGS = 12;

/** A file the agent changed, until the person has kept or undone it. `before` is null for a file it made. `after` is how it left it. */
export type AgentChange = { path: string; before: string | null; after: string; added: number; removed: number; /** The person typed in it between two edits of the agent. */ typed?: true };
export const [changes, setChanges] = createStore({ list: [] as AgentChange[] });
onWorkspaceFullReset(() => setChanges((s) => void (s.list = [])));

/** They are kept past a reload, as the unsaved text itself is: without them there would be no way back from it. */
const storedAt = (workspace: string) => `agent.changes.v1:${workspace}`;
const MAX_STORED = 1_000_000;

function store() {
	const workspace = workspaceKey();
	if (!workspace) return;
	const { list } = snapshot(changes);
	try {
		const text = JSON.stringify(list);
		if (list.length && text.length <= MAX_STORED) localStorage.setItem(storedAt(workspace), text);
		else localStorage.removeItem(storedAt(workspace));
	} catch {
		// No room for them: they last as long as the window does.
	}
}

/** Brings back the changes of the open project that were neither kept nor undone. */
export function restoreChanges() {
	const workspace = workspaceKey();
	if (!workspace || snapshot(changes).list.length) return;
	try {
		const kept = JSON.parse(localStorage.getItem(storedAt(workspace)) ?? "[]") as AgentChange[];
		const sound = kept.filter((c) => typeof c?.path === "string" && typeof c.after === "string" && (c.before === null || typeof c.before === "string"));
		if (sound.length) setChanges((s) => void (s.list = sound.map((c) => ({ path: c.path, before: c.before, after: c.after, ...(c.typed ? { typed: true as const } : {}), ...lineCounts(c.before ?? "", c.after) }))));
	} catch {
		// What is stored cannot be read.
	}
}

const plain = (text: string) => text.replace(/\r\n/g, "\n");
const linesOf = (text: string) => (text ? plain(text).replace(/\n$/, "").split("\n") : []);
const failed = (text: string): EditorAnswer => ({ text, failed: true });
const isSsl = (path: string) => languageFor(path) === "ssl";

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

/** The text of a file as the person sees it: from its editor when it has one. */
async function textOf(path: string): Promise<string | null> {
	const open = documents.get(path);
	if (open && !open.model.isDisposed()) return open.binary ? null : open.model.getValue();
	return backend.read(path).then((file) => (file.binary ? null : file.text), () => null);
}

/** What the language server finds in a text that was not there `before`, for the agent to put right. */
async function findingsSaid(path: string, text: string, before?: string): Promise<string> {
	if (!isSsl(path)) return "";
	const [now, was] = await Promise.all([
		analyzeStrictly(text, baseName(path), before).catch(() => null),
		before === undefined || !before.trim() ? null : analyzeStrictly(before, baseName(path)).catch(() => null),
	]);
	if (!now || now.timedOut) return "The language server did not answer, so this is not checked.";
	const old = new Set((was?.diagnostics ?? []).map((d) => `${d.code}|${d.message}`));
	const found = now.diagnostics.filter((d) => d.severity <= 2 && !old.has(`${d.code}|${d.message}`)).toSorted((a, b) => a.severity - b.severity || a.line - b.line);
	if (!found.length) return before === undefined ? "The language server finds nothing wrong." : "The language server finds nothing new.";
	return [`The language server finds${before === undefined ? "" : " since this change"}:`, ...found.slice(0, MAX_FINDINGS).map((d) => `- ${formatDiagnosticWithHint(d)}`), ...(found.length > MAX_FINDINGS ? [`- and ${found.length - MAX_FINDINGS} more`] : [])].join("\n");
}

/** The marks on the lines that the agent changed, by file. They stay with their lines while the person types. */
const marks = new Map<string, string[]>();
export function mark(path: string, change?: Pick<AgentChange, "before">) {
	const model = documents.get(path)?.model;
	if (!model || model.isDisposed()) return void marks.delete(path);
	const ranges = change ? changedRanges(linesOf(change.before ?? ""), linesOf(model.getValue())) : [];
	const ids = model.deltaDecorations(
		marks.get(path) ?? [],
		ranges.map(([first, last]) => ({
			range: new monaco.Range(first + 1, 1, last + 1, 1),
			options: { isWholeLine: true, className: "agent-changed-line", description: "changed by the agent" },
		})),
	);
	if (ids.length) marks.set(path, ids);
	else marks.delete(path);
}

function record(path: string, before: string | null, after: string, found = before) {
	setChanges((s) => {
		const had = s.list.find((c) => c.path === path);
		if (had && found !== null && plain(found) !== plain(had.after)) had.typed = true;
		if (had) Object.assign(had, { after, ...lineCounts(had.before ?? "", after) });
		else s.list.push({ path, before, after, ...lineCounts(before ?? "", after) });
		// Changed and changed back: there is nothing left to keep.
		s.list = s.list.filter((c) => c.before === null || plain(c.before) !== plain(c.after));
	});
	flush();
	store();
	mark(path, { before });
}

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

/** The edits of one file that follow each other are one line of the conversation, with their sum. */
let changing = { rel: "", added: 0, removed: 0 };
function stepOn(rel: string, { added, removed }: { added: number; removed: number }) {
	const said = () => `Changed ${short(rel)}  ${countsSaid(changing)}`;
	const before = changing.rel === rel ? said() : null;
	changing = { rel, added: (before ? changing.added : 0) + added, removed: (before ? changing.removed : 0) + removed };
	const lastNote = snapshot(agent).entries.at(-1)?.text;
	if (before !== lastNote) changing = { rel, added, removed };
	editorStep(said(), before === lastNote ? /^Changed / : undefined);
}

/** A file's folder and name: what tells it apart in a narrow panel. */
const short = (rel: string) => rel.split("/").slice(-2).join("/");

const hasTab = (path: string) => snapshot(state).groups.some((group) => group.tabs.includes(path));

const STOPPED = "The user stopped this.";
/** The person is typing in an editor: another file in front of it would get the rest of the word. */
const typing = () => Boolean(document.activeElement?.closest?.(".monaco-editor"));

/** Carries out one call of the agent. `wanted` says whether its turn is still the one that is out. */
export async function runEditorTool({ name, args }: Pick<EditorCall, "name" | "args">, wanted: () => boolean = () => true): Promise<EditorAnswer> {
	if (name === "search") {
		const sought = typeof args.text === "string" ? args.text.trim() : "";
		if (!sought) return failed("Give the text to look for.");
		const unsaved = snapshotUnsavedPaths().flatMap((path) => {
			const doc = documents.get(path);
			return doc && !doc.binary && !doc.model.isDisposed() ? [{ path, text: doc.model.getValue() }] : [];
		});
		const { hits, timedOut } = await backend.searchScan(sought, {}, unsaved);
		const shown = hits.flatMap((hit) => {
			const file = fileNamed(hit.path);
			return typeof file === "string" ? [] : [`${file.rel}:${hit.line}: ${hit.text.trim().slice(0, 200)}`];
		});
		editorStep(`Looked for “${sought.slice(0, 60)}”: ${shown.length} ${shown.length === 1 ? "line" : "lines"}`);
		return { text: [...(shown.length ? shown.slice(0, MAX_HITS) : ["Nothing in the project has it. If it is a part of SSL itself, look it up with editor_reference."]), ...(shown.length > MAX_HITS ? [`and ${shown.length - MAX_HITS} more lines`] : []), ...(timedOut ? ["The search ran out of time: there may be more."] : [])].join("\n") };
	}
	if (name === "reference") {
		const sought = typeof args.text === "string" ? args.text.trim() : "";
		if (!sought) return failed("Give a name of SSL, or what you look for.");
		const { text, found } = await referenceSaid(sought, snapshot(state).workspace?.root ?? "", room(READ_CHARS, budgetNow()));
		editorStep(`Looked up “${sought.slice(0, 60)}” in the reference: ${found || "nothing"}`);
		return { text };
	}
	const file = fileNamed(args.path);
	if (typeof file === "string") return failed(file);
	const path = await spelled(file.path);
	const rel = relativeInWorkspace(path).replace(/\\/g, "/");
	if (name === "create") {
		if (typeof args.text !== "string" || !args.text.trim()) return failed("Give the whole text of the file.");
		if (isPathReadOnly(path)) return failed(`${rel} is in a folder that is read-only here.`);
		if (documents.has(path) || (await fileExists(path))) return failed(`${rel} is there already. Read it, and change it with edit.`);
		const text = `${plain(args.text).trimEnd()}\n`;
		if (!wanted()) return failed(STOPPED);
		if (!(await createFileWithText(path, text))) return failed(`${rel} was not created.`);
		void scriptsCameTo(path, path, "file");
		setState((s) => void (s.treeVersion += 1));
		await openFile(path, { keep: true, ...(typing() ? { behind: true } : { quiet: true }) });
		record(path, null, text);
		editorStep(`Created ${short(rel)}  +${linesOf(text).length}`);
		return { text: `Created ${rel}.\n${await findingsSaid(path, text)}`.trim() };
	}
	// A cell of a table that is being typed in belongs to the row it is in now.
	if (name === "edit" && documents.has(path)) commitPendingEdits();
	const text = await textOf(path);
	if (text === null) return failed(`There is no text file ${rel}. Search for its name to find where it is.`);
	if (name === "check") {
		editorStep(`Checked ${short(rel)}`);
		return { text: (await findingsSaid(path, text)) || "The language server checks SSL files only." };
	}
	if (name === "read") {
		const lines = plain(text).split("\n");
		if (text && Number(args.from) > lines.length) return failed(`${rel} has ${lines.length} lines.`);
		const [from, to] = [Math.max(1, Math.trunc(Number(args.from)) || 1), Math.min(lines.length, Math.trunc(Number(args.to)) || lines.length)];
		const most = room(READ_CHARS, budgetNow());
		const out: string[] = [];
		let used = 0;
		let at = from;
		for (; at <= to && used < most; at++) {
			const line = lines[at - 1]!;
			const left = most - used;
			out.push(`${at}\t${line.length > left ? `${line.slice(0, left)} (the rest of this line is not shown)` : line}`);
			used += line.length + 8;
		}
		if (at <= to) out.push(`(lines ${at} to ${to} are not shown: read them with from ${at})`);
		editorStep(`Read ${short(rel)}${from > 1 || at <= lines.length ? `, lines ${from}-${at - 1}` : ""}`);
		return { text: out.join("\n") || "The file is empty." };
	}
	if (isPathReadOnly(path)) return failed(`${rel} is in a folder that is read-only here.`);
	const next = edited(text, String(args.old_text ?? ""), String(args.new_text ?? ""));
	if (typeof next === "string") return failed(next);
	// Into its editor, where the person sees it and can take it back. The file is saved by who saves the others.
	if (!documents.has(path) || !hasTab(path)) await openFile(path, { keep: true, behind: true });
	const doc = documents.get(path);
	if (!wanted()) return failed(STOPPED);
	if (!doc || doc.model.isDisposed()) return failed(`${rel} could not be opened in an editor, so it was not changed.`);
	if (doc.model.getValue() !== text) return failed(`${rel} was changed by the user just now. Read it again.`);
	if (!applyText(path, next.text)) return failed(`${rel} could not be changed.`);
	const after = doc.model.getValue();
	const before = snapshot(changes).list.find((c) => c.path === path)?.before;
	record(path, before === undefined ? text : before, after, text);
	stepOn(rel, lineCounts(text, after));
	// All that is wrong in a file the agent made is its own: nothing of it was there before.
	return { text: `Changed ${rel}.\n${await findingsSaid(path, after, before === null ? undefined : (before ?? text))}`.trim() };
}

/** One at a time and in order: the second edit of a file is of the text the first one left. */
let last: Promise<unknown> = Promise.resolve();
on("agent", ({ type, data }) => {
	if (type !== "editor.call") return;
	const call = data as EditorCall;
	const turn = turnInEditors(call.sessionID);
	// Another window's question: that one answers.
	if (!turn) return;
	const wanted = () => turnInEditors(call.sessionID) === turn;
	last = last.then(async () => {
		const answer = wanted() ? await runEditorTool(call, wanted).catch((e) => failed(String(e?.message ?? e))) : failed(STOPPED);
		await backend.agent("editorAnswer", [{ id: call.id, ...answer }]).catch(() => {});
	});
});

const comparison = (path: string) => `What the agent changed: ${relativeInWorkspace(path)}`;

const letGo = (path: string) => {
	// There is nothing left to compare.
	if (currentReviewSync()?.title === comparison(path)) closeReview();
	setChanges((s) => void (s.list = s.list.filter((c) => c.path !== path)));
	flush();
	store();
	mark(path);
};

/** The change stays, and is no longer asked about. */
export const keepChanges = (paths = snapshot(changes).list.map((c) => c.path)) => paths.forEach(letGo);

pathChanges.renamed.add((rename) => {
	const { list } = snapshot(changes);
	if (!list.some((c) => rename(c.path) !== c.path)) return;
	for (const [path, ids] of [...marks]) if (rename(path) !== path) marks.delete(path), marks.set(rename(path), ids);
	setChanges((s) => {
		for (const c of s.list) c.path = rename(c.path);
	});
	flush();
	store();
});

/** Puts files back as they were before the agent. What the person has typed there since goes too, so that is asked. */
export async function undoChanges(paths = snapshot(changes).list.map((c) => c.path)) {
	for (const path of paths) {
		const change = snapshot(changes).list.find((c) => c.path === path);
		if (!change) continue;
		if (documents.has(path)) commitPendingEdits();
		const now = await textOf(path);
		if (now === null) {
			notify(`${baseName(path)} is not there any more, so there is nothing to undo.`);
			letGo(path);
			continue;
		}
		if (change.typed || plain(now) !== plain(change.after)) {
			const anyway = change.before === null ? OS.moveToBin : "Undo all of it";
			if ((await choose(`${baseName(path)} was changed after the agent's edit. Undoing takes those changes away too.`, [anyway], { danger: anyway })) !== anyway) continue;
		}
		if (change.before === null) {
			await backend.trash(path);
			// What the agent put right in it after making it was never saved, and is not to be kept either.
			for (let group = snapshot(state).groups.length - 1; group >= 0; group--) {
				if (snapshot(state).groups[group]?.tabs.includes(path)) await closeTab(path, group, { discard: true, pinned: true });
			}
			fileRemoved(path);
			setState((s) => void (s.treeVersion += 1));
		} else {
			if (!documents.has(path)) await openFile(path, { keep: true, behind: true });
			if (!applyText(path, change.before)) {
				notify(`${baseName(path)} could not be put back: it is not open in an editor.`, "error");
				continue;
			}
		}
		letGo(path);
	}
}

/** The file before the agent beside what it is now. */
export async function seeChange(path: string) {
	const change = snapshot(changes).list.find((c) => c.path === path);
	const now = change && (await textOf(path));
	if (!change || now === null || now === undefined) return;
	await openReview({
		title: comparison(path),
		path,
		original: change.before ?? "",
		proposed: now,
		language: languageFor(path),
		compare: { left: "Before the agent", right: "Now" },
		replaceable: true,
		onAccept: () => {},
	});
}

export const keep = (paths?: string[]) => void safely("Could not keep the change", () => keepChanges(paths));
export const undo = (paths?: string[]) => void safely("Could not undo the change", () => undoChanges(paths));
export const see = (path: string) => void safely("Could not open the comparison", () => seeChange(path));
export { countsSaid };
