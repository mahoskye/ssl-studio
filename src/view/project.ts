// The open folder as a project: its settings (.ssl-studio/project.toml) and
// its documents. The Bun process reads them (src/bun/project.ts); the Docs
// and Health panels show them.
import { createEffect, createMemo, createSignal, onCleanup, snapshot } from "solid-js";
import type { DocFile } from "../shared/protocol";
import { isTablePath } from "../shared/csv";
import { folderParts, folderSaid, typedDocument, typedParts } from "../shared/docSections";
import { statusChoices } from "../shared/projectDocs";
import { snippetAsText, TEMPLATES } from "../shared/houseStyle";
import { languageFor } from "../shared/languages";
import { baseName, dirName, isInside, joinPath, relativeTo } from "../shared/paths";
import { keepAsking } from "./asyncQuery";
import { isTestScriptInWorkspace } from "./graph/model";
import { backend } from "./backend";
import { ask, choose } from "./dialogs";
import { showPanel } from "./panels/registry";
import { activePath, canonical, fileRemoved, heldFromBefore, historyChanged, isInsideWorkspace, isPathReadOnly, isPrimaryReadOnly, loadProject, loadSettings, notify, onWorkspaceFullReset, openFile, setState, state, workspaceFolders, workspaceKey, workspaceResetEpoch } from "./state";

/**
 * Creates a brand-new file with `text`, removes any 0-byte orphan if writing fails,
 * and notifies the Local History panel for closed-file writes.
 */
export async function createFileWithText(dest: string, text: string): Promise<boolean> {
	const startRoot = state.workspace?.root ?? null;
	const startWsKey = state.workspace ? workspaceKey(state.workspace) : null;
	const startEpoch = workspaceResetEpoch();
	const sameWs = () =>
		startRoot === null
			? workspaceResetEpoch() === startEpoch
			: Boolean(state.workspace && state.workspace.root === startRoot && workspaceKey(state.workspace) === startWsKey && workspaceResetEpoch() === startEpoch);
	try {
		await backend.create(dest, "file");
	} catch (e) {
		if (!sameWs()) return false;
		throw e;
	}
	if (!sameWs() || isPathReadOnly(dest)) return false;
	try {
		await backend.write(dest, text);
	} catch (e) {
		if (!sameWs()) return false;
		if (!isPathReadOnly(dest)) {
			const sizes = await backend.sizes([dest]).catch(() => null);
			if (sizes?.[dest] === 0 && sameWs() && !isPathReadOnly(dest)) await backend.trash(dest).catch(() => {});
		}
		if (!sameWs()) return false;
		throw e;
	}
	if (!sameWs()) return false;
	historyChanged.fire(canonical(dest));
	return true;
}

const [docs, setDocs] = createSignal<DocFile[]>([]);
const [docsLoading, setDocsLoading] = createSignal(false);
const [docsError, setDocsError] = createSignal("");
export { docs, docsLoading, docsError };

/** The statuses that the project's documents of this one's kind have: a status is chosen from them first. */
export const statusesUsed = (file: { group?: string; kind?: string } | undefined) =>
	file ? docs().filter((d) => d.exists && d.group === file.group && (file.group === "tickets" || d.kind === file.kind)).map((d) => d.status) : [];
export const statusesFor = (file: DocFile | undefined): string[] => statusChoices(file, statusesUsed(file));

export const isMarkdown = (path: string | null | undefined) => Boolean(path && /\.(md|markdown)$/i.test(path));

/** Whether a file's lines are wrapped at the editor's edge: a document's always, as in VS Code, since a paragraph is one line; all others by the setting. */
export const wrapsLines = (path: string | null | undefined, setting: boolean | undefined) => Boolean(setting) || isMarkdown(path);
/** Whether a script is one of the project's tests: in the folder its settings name, or, without settings, in one called Tests. */
export const isTestScript = (path: string) => isTestScriptInWorkspace(path, workspaceFolders(), state.project?.tests || "tests", !state.project?.configured);
/** A table of values: a registry, or any other CSV, TSV, or TAB file. */
export const isTable = isTablePath;

/** What the project should have and does not, in words for the user. */
export function projectGaps(): { file: DocFile; problem: string }[] {
	return docs()
		.filter((d) => d.group === "project" && (!d.exists || d.untouched))
		.map((file) => ({ file, problem: file.exists ? "not written yet" : "missing" }));
}

/** Keeps the document list current: call once, inside the app's root. */
export function useProject() {
	let session = "";
	const list = keepAsking({
		ask: () => backend.docs(),
		show: (found) => {
			setDocs(found);
			setDocsError("");
		},
		fail: (e: any) => {
			setDocs([]);
			setDocsError(String(e?.message ?? e));
		},
		busy: setDocsLoading,
	});
	const stopWsReset = onWorkspaceFullReset(() => {
		list.stop();
		setDocs([]);
		setDocsError("");
		setDocsLoading(Boolean(state.workspace?.root));
	});
	onCleanup(() => {
		stopWsReset();
		list.stop();
	});
	const source = createMemo(
		() => [state.workspace?.root, workspaceKey(state.workspace), workspaceResetEpoch(), state.treeVersion, state.settings.templatesFolder ?? ""] as const,
		{ equals: (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3] && a[4] === b[4] },
	);
	createEffect(source, ([root, wsKey, epoch]) => {
		// Another workspace: what is under way is the old one's answer, and is not shown.
		const now = JSON.stringify([root, wsKey, epoch]);
		if (now !== session) {
			session = now;
			list.stop();
			setDocs([]);
			setDocsError("");
		}
		if (root) list.changed();
		else setDocsLoading(false);
	});
}

/** The sentence that asks before "Set up project" writes anything. */
export const setupQuestion = (folder: string, files: string[]) =>
	`Set up ${folder} as a project? ${files.length === 1 ? "This file" : `These ${files.length} files`} will be created, and nothing that exists is changed:\n${files.map((f) => `  ${f}`).join("\n")}`;

/**
 * Writes project.toml, README.md and AGENTS.md where they are missing, and
 * shows them. It says what it will create first, and writes only on a yes.
 */
export async function setUpProject() {
	if (!state.workspace) return notify("Open a folder first.");
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to set up the project.", "error");
	const startRoot = state.workspace.root;
	const startKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const stillSameWs = () => {
		const ws = snapshot(state).workspace;
		return Boolean(ws && ws.root === startRoot && workspaceKey(ws) === startKey && workspaceResetEpoch() === startEpoch);
	};
	let made: string[];
	try {
		const planned = await backend.setupPreview();
		if (!stillSameWs()) return;
		if (!planned.length) return notify("This project already has its settings, README and AGENTS files.");
		// The self-test presses the button on a copy of the workspace and has nobody to ask.
		if (!state.info?.selftest && (await choose(setupQuestion(state.workspace!.name, planned), [`Create ${planned.length === 1 ? "the file" : `${planned.length} files`}`])) === null) return;
		if (!stillSameWs()) return;
		if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to set up the project.", "error");
		made = await backend.setupProject();
	} catch (e: any) {
		if (!stillSameWs()) return;
		return notify(String(e?.message ?? e), "error");
	}
	if (!stillSameWs()) return;
	await Promise.all([loadProject(), loadSettings()]);
	if (!stillSameWs()) return;
	setState((s) => {
		s.treeVersion += 1;
	});
	notify(
		made.length ? `Created ${made.join(", ")}.` : "This project already has its settings, README and AGENTS files.",
		"info",
		made.length ? { label: "Undo", run: () => { if (stillSameWs()) void undoSetUp(); } } : undefined,
	);
	showPanel("docs");
	let readme: DocFile | undefined;
	try {
		readme = (await backend.docs()).find((d) => d.group === "project" && /^readme\.md$/i.test(d.name));
	} catch {
		return;
	}
	if (readme?.exists && stillSameWs()) await openFile(readme.path);
}

/**
 * Takes back the last "Set up project": the files it created go, except any
 * that have been changed since, which are someone's work now.
 */
export async function undoSetUp() {
	if (!state.workspace) return notify("Open a folder first.");
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to undo project setup.", "error");
	const root = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const stillSameWs = () => {
		const ws = snapshot(state).workspace;
		return Boolean(ws && ws.root === root && workspaceKey(ws) === startWsKey && workspaceResetEpoch() === startEpoch);
	};
	let result: { removed: string[]; kept: string[] };
	try {
		result = await backend.setupUndo();
	} catch (e: any) {
		if (!stillSameWs()) return;
		return notify(String(e?.message ?? e), "error");
	}
	if (!stillSameWs()) return;
	for (const file of result.removed) fileRemoved(joinPath(root, ...file.split(/[\\/]/)));
	await Promise.all([loadProject(), loadSettings()]);
	if (!stillSameWs()) return;
	setState((s) => {
		s.treeVersion += 1;
	});
	if (!result.removed.length && !result.kept.length) return notify("Nothing to undo: no project was set up here in this session.");
	notify(`${result.removed.length ? `Removed ${result.removed.join(", ")}.` : "Nothing was removed."}${result.kept.length ? ` Kept, because ${result.kept.length === 1 ? "it has" : "they have"} been changed since: ${result.kept.join(", ")}.` : ""}`);
}

/** A new Markdown file in the project's docs folder, opened as text. */
export const newDoc = () => newDocIn();

/**
 * A new Markdown file in one of the project's folders (the docs folder, when
 * none is named), opened as text. A name with a folder before it ("guides/Intro")
 * puts the document in that folder, which is made when it is not there.
 * Returns whether a document was made.
 */
export async function newDocIn(folder?: string): Promise<boolean> {
	if (!state.workspace || !state.project) return notify("Open a folder first."), false;
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to create a document.", "error"), false;
	const startRoot = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const sameWs = () => Boolean(state.workspace && state.workspace.root === startRoot && workspaceKey(state.workspace) === startWsKey && workspaceResetEpoch() === startEpoch);
	const into = folderParts(folder ?? state.project.docs);
	if (isPathReadOnly(joinPath(startRoot, ...into))) {
		return notify("This document folder is read-only. Unlock it to create a document.", "error"), false;
	}
	// A slash in the name is a folder, not part of the name: said, since it is not what a title's slash means.
	const typed = (await ask(`Name of the new document in ${folderSaid(into.join("/"))} (a folder may come first: guides/Intro)`))?.trim();
	if (!typed) return false;
	if (!sameWs()) return false;
	const named = typedDocument(typed);
	if ("problem" in named) return notify(named.problem, "error"), false;
	const path = joinPath(startRoot, ...into, ...named.folders, named.file);
	if (isPrimaryReadOnly() || isPathReadOnly(path)) {
		return notify("This document folder is read-only. Unlock it to create a document.", "error"), false;
	}
	if (await heldFromBefore(path)) return false;
	if (!sameWs() || isPrimaryReadOnly() || isPathReadOnly(path)) return false;
	let created = false;
	try {
		created = await createFileWithText(path, `# ${named.title}\n\n`);
	} catch (e: any) {
		if (!sameWs()) return false;
		return notify(String(e?.message ?? e), "error"), false;
	}
	if (!created || !sameWs()) return false;
	setState((s) => {
		s.treeVersion += 1;
	});
	// Under the heading, where its text begins.
	await openFile(path, { reveal: { line: 3 } });
	return true;
}

/** The house templates a file of code starts from: which one, what it is called in a question, and the ending it gets. */
const CODE_FILES = {
	script: { template: "banner", one: "script", ending: ".ssl" },
	datasource: { template: "datasource", one: "data source", ending: ".ds" },
	class: { template: "class", one: "class", ending: ".ssl" },
} as const;

/**
 * A new file of code, beside the script that is open, or in the project's code folder: its name is asked, and it
 * opens with the house template in it. Returns the file and the template with its tab stops, named after the file.
 */
export async function newCodeFile(kind: keyof typeof CODE_FILES): Promise<{ path: string; body: string } | null> {
	if (!state.workspace || !state.project) return notify("Open a folder first."), null;
	const { template, one, ending } = CODE_FILES[kind];
	const startRoot = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const sameWs = () => Boolean(state.workspace && state.workspace.root === startRoot && workspaceKey(state.workspace) === startWsKey && workspaceResetEpoch() === startEpoch);
	const open = activePath();
	const beside = open && isInsideWorkspace(open) && languageFor(open) === "ssl" && !isPathReadOnly(open) ? dirName(open) : null;
	const into = beside ?? joinPath(startRoot, ...folderParts(state.project.code));
	if (isPathReadOnly(into)) return notify(`The folder for a new ${one} is read-only.`, "error"), null;
	const said = isInside(startRoot, into) ? folderSaid(relativeTo(startRoot, into)) : folderSaid(baseName(into));
	const typed = (await ask(`Name of the new ${one} in ${said}, or Category.Name`))?.trim();
	if (!typed || !sameWs()) return null;
	// An ending of another kind of code would make a file that is not what its name says.
	const isSource = /\.ds(\.txt)?$/i.test(typed);
	if (languageFor(typed) === "ssl" && isSource !== (kind === "datasource")) {
		return notify(isSource ? `“${baseName(typed)}” is the name of a data source: use “New data source…” for it, or leave out the ending.` : `“${baseName(typed)}” is the name of a script: use “New script…” or “New class…” for it, or leave out the ending.`, "error"), null;
	}
	const whole = languageFor(typed) === "ssl" ? typed : `${typed}${ending}`;
	// Category.Name is how code and tickets call it: a dot in the name of a file would keep it from being found by that.
	const dotted = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)(\.(?:ssl|ds)(?:\.txt)?)$/i.exec(whole);
	const named = typedParts(dotted ? `${dotted[1]}/${dotted[2]}${dotted[3]}` : whole, "file");
	if ("problem" in named) return notify(named.problem, "error"), null;
	// The category's folder stands beside that of the open script, whatever its capitals.
	const code = joinPath(startRoot, ...folderParts(state.project.code));
	const among = !dotted ? into : beside && isInside(code, beside) && canonical(beside) !== canonical(code) ? dirName(beside) : code;
	if (dotted) {
		const there = (await backend.list(among).catch(() => null))?.find((entry) => entry.kind === "dir" && entry.name.toLowerCase() === dotted[1]!.toLowerCase());
		if (!sameWs()) return null;
		if (there) named.parts[0] = there.name;
	}
	const path = joinPath(among, ...named.parts);
	if (isPathReadOnly(path)) return notify(`The folder for a new ${one} is read-only.`, "error"), null;
	if (await heldFromBefore(path)) return null;
	if (!sameWs() || isPathReadOnly(path)) return null;
	const name = named.parts.at(-1)!.replace(/(\.[a-z]+)(\.txt)?$/i, "");
	const body = TEMPLATES.find((known) => known.id === template)!.body().replaceAll("${1:Name}", name);
	try {
		if (!(await createFileWithText(path, snippetAsText(body))) || !sameWs()) return null;
	} catch (e: any) {
		if (sameWs()) notify(String(e?.message ?? e), "error");
		return null;
	}
	setState((s) => {
		s.treeVersion += 1;
	});
	await openFile(path, { keep: true });
	return sameWs() ? { path, body } : null;
}

/**
 * A new folder in one of the project's folders, asked for from the heading of
 * its list in the Docs panel. That list shows documents, so an empty folder is
 * not in it: where a document can be named straight into the folder (`first`),
 * its name is asked for next (a plain document, or what `first` itself starts:
 * a list's own kind of document), and otherwise a notice says where the folder is.
 * Answers whether a folder was made.
 */
export async function newFolderIn(folder: string, first: boolean | ((made: string) => Promise<boolean>)): Promise<boolean> {
	if (!state.workspace || !state.project) return notify("Open a folder first."), false;
	if (isPrimaryReadOnly()) return notify("The Primary workspace folder is read-only. Unlock it to create a folder.", "error"), false;
	const startRoot = state.workspace.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const sameWs = () => {
		const ws = snapshot(state).workspace;
		return Boolean(ws && ws.root === startRoot && workspaceKey(ws) === startWsKey && workspaceResetEpoch() === startEpoch);
	};
	const into = folderParts(folder);
	if (isPathReadOnly(joinPath(startRoot, ...into))) {
		return notify("This document folder is read-only. Unlock it to create a folder.", "error"), false;
	}
	const typed = (await ask(`Name of the new folder in ${folderSaid(into.join("/"))}`))?.trim();
	if (!typed) return false;
	if (!sameWs()) return false;
	const named = typedParts(typed);
	if ("problem" in named) return notify(named.problem, "error"), false;
	const targetDir = joinPath(startRoot, ...into, ...named.parts);
	if (isPrimaryReadOnly() || isPathReadOnly(targetDir)) {
		return notify("This document folder is read-only. Unlock it to create a folder.", "error"), false;
	}
	const made = [...into, ...named.parts].join("/");
	try {
		await backend.create(targetDir, "dir");
	} catch (e: any) {
		if (!sameWs()) return false;
		return notify(String(e?.message ?? e), "error"), false;
	}
	if (!sameWs()) return false;
	setState((s) => {
		s.treeVersion += 1;
	});
	if (first && (await (typeof first === "function" ? first(made) : newDocIn(made)))) return true;
	if (!sameWs()) return true;
	notify(`Made the folder ${made}/. It is empty, so this list does not show it yet; the Explorer does.`);
	return true;
}
