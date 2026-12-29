// What is typed in Settings as JSON, or in Customizations, and is not saved. It is in no document, and the views it
// is typed in are taken away with their tab, so it is held here: it is there when one comes back. It is also kept
// where the unsaved text of files is (ADR 0042), so that it is there after the app was closed too.
import { createSignal } from "solid-js";
import type { CustomizationKind } from "../../shared/agentCustomizations";
import { lineEnds } from "../../shared/fileKind";
import { joinPath } from "../../shared/paths";
import { IN_SETTINGS, type SettingsScope, type Workspace } from "../../shared/protocol";
import { backend } from "../backend";
import { choose } from "../dialogs";
import { canonical, isInsideWorkspace, log } from "../state";

/** Whose the text is, what it is of, and the file it is for. Settings as JSON are the user's or the workspace's: two scopes can have one file. */
export type DraftOf = { scope: SettingsScope; what: "json" | "mcp" | CustomizationKind; path: string };
/** The text as it was typed, and the file as those edits found it: what tells whether the file has changed since. */
export type Draft = DraftOf & { text: string; saved: string };

const drafts = new Map<string, Draft>();
/** The drafts that the app's store does not have as they are now. */
const changed = new Set<string>();
const [seen, setSeen] = createSignal(0);
let count = 0;
const said = () => setSeen(++count);

const nameOf = (of: DraftOf) => `${IN_SETTINGS}${of.scope}:${of.what}:${of.path}`;
/** What a kept text is of, from its name in the store. A path has colons of its own on Windows. */
function ofName(name: string): DraftOf | null {
	const parts = /^settings:(user|workspace|folder):(json|mcp|skill|agent|instruction|prompt):([^]+)$/.exec(name);
	return parts && { scope: parts[1] as SettingsScope, what: parts[2] as DraftOf["what"], path: parts[3]! };
}

let writing: Promise<string | null> | undefined;
/** Has the store follow: one write after another, each with what has changed by then. Says why where it could not. */
export function draftsKept(): Promise<string | null> {
	if (writing) return writing;
	if (!changed.size) return Promise.resolve(null);
	return (writing = (async () => {
		let why: string | null = null;
		while (changed.size && why === null) {
			const names = [...changed];
			try {
				await sendDrafts();
			} catch (e: any) {
				for (const name of names) changed.add(name);
				why = String(e?.message ?? e);
			}
		}
		writing = undefined;
		return why;
	})());
}

function sendDrafts() {
	const names = [...changed];
	changed.clear();
	return backend.unsavedKeep(
		IN_SETTINGS,
		names.flatMap((name) => {
			const draft = drafts.get(name);
			return draft ? [{ path: name, text: draft.text, saved: { text: draft.saved, mtime: 0 } }] : [];
		}),
		names.filter((name) => !drafts.has(name)),
	);
}

/** As the page goes: what the store does not have yet is sent now, since nothing after this is sure to run. */
export function keepDraftsOnLeave() {
	if (changed.size) void sendDrafts().catch(() => undefined);
}

/** Holds a text that is typed over `saved`. The same text as there is no draft: it was saved, or taken back. */
export function keepDraft(of: DraftOf, text: string, saved: string) {
	const name = nameOf(of);
	const was = drafts.get(name);
	if (text === saved ? !was : was?.text === text && was.saved === saved) return;
	// The one typed in last comes last.
	drafts.delete(name);
	if (text !== saved) drafts.set(name, { scope: of.scope, what: of.what, path: of.path, text, saved });
	changed.add(name);
	said();
	void draftsKept();
}

export const forgetDraft = (of: DraftOf) => keepDraft(of, "", "");

export const draftOf = (of: DraftOf): Draft | undefined => (seen(), drafts.get(nameOf(of)));

/** The drafts that can be seen in this window: the user's own, and those of files of the open workspace. */
export const draftsHere = (ws: Workspace | null): Draft[] => (
	seen(), [...drafts.values()].filter((draft) => draft.scope === "user" || Boolean(ws && (draft.path === ws.workspaceFile || isInsideWorkspace(draft.path, ws))))
);

/** Whether there is text in one of the two pages that is not saved: its tab has the mark of an unsaved file then. */
export const unsavedIn = (page: "settings" | "customizations", ws: Workspace | null): boolean => draftsHere(ws).some((draft) => (draft.what === "json") === (page === "settings"));

/** How many there are: the app closes its window only when they are kept, as it does for files. */
export const unsavedDrafts = () => (seen(), drafts.size);

/** Whether a scope of Settings has JSON that is not saved. The first folder of a workspace that is no file has its settings with the workspace. */
export function jsonUnsavedIn(scope: SettingsScope, ws: Workspace | null): boolean {
	return draftsHere(ws).some((draft) => {
		if (draft.what !== "json" || (draft.scope === "user") !== (scope === "user")) return false;
		if (scope === "user") return true;
		return scope === "folder" ? draft.path !== ws!.workspaceFile : canonical(draft.path) === canonical(ws!.workspaceFile ?? joinPath(ws!.root, ".ssl-studio/settings.json"));
	});
}

/** A file's text as a text box gives it back: with \n, whatever line ends the file has. What is typed is measured by it. */
export const asTyped = (text: string) => text.replace(/\r\n?/g, "\n");
/** What was typed, with the line ends of the file it goes to. */
export const asWritten = (text: string, file: string) => text.replaceAll("\n", lineEnds(file));

/** What stands on the disk is not written over without a word: says whether to write, to take what is there, or neither. */
export async function overWhatIsThere(name: string, there: string | undefined, saved: string, text: string): Promise<"write" | "reload" | null> {
	if (there === undefined || there === saved || there === text) return "write";
	const [WRITE, RELOAD] = ["Overwrite what is on disk", "Reload from disk"] as const;
	const answer = await choose(`${name} changed on disk after you began to edit it. Saving would replace what is there.`, [WRITE, RELOAD], { danger: WRITE });
	return answer === WRITE ? "write" : answer === RELOAD ? "reload" : null;
}

let recalled: Promise<void> | undefined;
/** Puts what was kept from last time beside what is typed now. Once; asked again only where it could not be read. */
export const recallDrafts = (): Promise<void> =>
	(recalled ??= backend.unsavedKept(IN_SETTINGS).then(
		(kept) => {
			for (const each of Array.isArray(kept) ? kept : []) {
				const of = ofName(each.path);
				if (!of || drafts.has(each.path) || changed.has(each.path)) continue;
				drafts.set(each.path, { ...of, text: each.text, saved: each.saved?.text ?? "" });
			}
			said();
		},
		(e: any) => {
			recalled = undefined;
			log(`what was typed in Settings could not be read: ${String(e?.message ?? e)}`);
		},
	));

/** Before the window closes. Asks only where the store could not be written, since closing would then lose the text. */
export async function leaveDraftsKept(): Promise<boolean> {
	if ((await draftsKept()) === null || !drafts.size) return true;
	const DISCARD = "Discard changes";
	return (await choose("What is typed in Settings and not saved could not be kept for next time. Closing the window would lose it.", [DISCARD], { danger: DISCARD })) === DISCARD;
}
