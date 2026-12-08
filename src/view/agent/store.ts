// The Agent panel's state: opencode's status, models, the conversation.
import { createStore, snapshot } from "solid-js";
import { isLocalModelRef } from "../../shared/agentModels";
import type { AgentModel, AgentReply, AgentStatus, AgentThreadRecord, AgentThreadSummary } from "../../shared/protocol";
import { backend, on } from "../backend";
import { canonical, log, notify, onWorkspaceFullReset, saveSetting, state, workspaceKey } from "../state";
import { choose } from "../dialogs";
import { looksCut } from "../plan/assist";
import { attempt, cutNote, decideModel, errorText, Turns } from "./logic";

export type EntryMeta = {
	ticket?: string;
	codePath?: string;
	isCatalogPrompt?: boolean;
};

export type Entry = {
	id: number;
	role: "user" | "agent" | "note";
	text: string;
	sessionID?: string;
	streaming?: boolean;
	meta?: string;
	turn?: EntryMeta;
};

export type SavedThreadEntry = Omit<Entry, "id" | "streaming">;

export type SavedThread = {
	id: string;
	title: string;
	updatedAt: number;
	ticket?: string;
	model?: string;
	personaId?: string;
	pinned?: boolean;
	entryCount?: number;
	entries: SavedThreadEntry[];
};

const MAX_THREADS = 5;
const MAX_SQLITE_THREADS = 100;
const MAX_THREAD_ENTRIES = 40;
const MAX_SQLITE_ENTRIES = 500;
export const MAX_SAVED_ENTRY_CHARS = 16_000;
export const MAX_SAVED_THREADS_CHARS = 256_000;
const TRUNC_SUFFIX = "\n… (truncated)";
const threadStorageKey = (canonRoot: string) => `agent.threads.v1:${canonRoot}`;

let activeWorkspaceKey: string | null = null;
let activeRawRoot: string | null = null;
/** Thread ID currently awaiting lazy SQLite load so an early `ask()` never saves empty entries over its full history. */
let loadingThreadId: string | null = null;
/** Monotonic epoch incremented on workspace switches / conversation resets so late turn events never bleed across workspaces. */
let turnEpoch = 0;
/** Monotonic counter for workspace-level SQLite thread list hydration (bumped only on workspace switch / history clear). */
let hydrateSeq = 0;
/** Monotonic counter for per-thread lazy-load / auto-restore (bumped on thread switch, new/clear conversation, or chat ask). */
let threadLoadSeq = 0;
/** Thread IDs deleted in this workspace session so an in-flight hydration cannot resurrect them. */
const deletedThreadIds = new Set<string>();
/** Thread IDs mutated locally (saved or pinned) in this workspace session so stale SQLite summaries cannot clobber them. */
const locallyMutatedThreads = new Set<string>();

function clipSavedText(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const keep = Math.max(0, limit - TRUNC_SUFFIX.length);
	return `${text.slice(0, keep)}${TRUNC_SUFFIX}`;
}

/** Caps per-entry length and total serialized JSON payload size so large agent replies cannot exhaust localStorage quota. */
export function trimThreadsForStorage(
	threads: readonly SavedThread[],
	maxEntryChars = MAX_SAVED_ENTRY_CHARS,
	maxTotalChars = MAX_SAVED_THREADS_CHARS,
): SavedThread[] {
	const list: SavedThread[] = threads.slice(0, MAX_THREADS).map((t) => ({
		...t,
		entries: t.entries.slice(-MAX_THREAD_ENTRIES).map((e) => ({
			...e,
			text: clipSavedText(e.text, maxEntryChars),
		})),
	}));
	while (list.length > 1 && JSON.stringify(list).length > maxTotalChars) {
		list.pop();
	}
	if (list.length === 1) {
		const only = list[0]!;
		while (only.entries.length > 1 && JSON.stringify(list).length > maxTotalChars) {
			only.entries.shift();
		}
		if (only.entries.length === 1 && JSON.stringify(list).length > maxTotalChars) {
			const overhead = JSON.stringify([{ ...only, entries: [{ ...only.entries[0]!, text: "" }] }]).length;
			const room = Math.max(64, maxTotalChars - overhead - 64);
			only.entries[0] = { ...only.entries[0]!, text: clipSavedText(only.entries[0]!.text, room) };
		}
	}
	return list;
}

function readSavedThreads(canonRoot: string): SavedThread[] {
	try {
		const raw = localStorage.getItem(threadStorageKey(canonRoot));
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const out: SavedThread[] = [];
		for (const item of parsed) {
			if (!item || typeof item !== "object") continue;
			const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
			const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : "Agent conversation";
			const updatedAt = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now();
			const ticket = typeof item.ticket === "string" && item.ticket.trim() ? item.ticket.trim() : undefined;
			const rawEntries = Array.isArray(item.entries) ? item.entries : [];
			const entries: SavedThreadEntry[] = [];
			for (const e of rawEntries.slice(-MAX_THREAD_ENTRIES)) {
				if (!e || typeof e !== "object") continue;
				if (e.role !== "user" && e.role !== "agent" && e.role !== "note") continue;
				if (typeof e.text !== "string") continue;
				const turn =
					e.turn && typeof e.turn === "object"
						? {
								...(typeof e.turn.ticket === "string" ? { ticket: e.turn.ticket } : {}),
								...(typeof e.turn.codePath === "string" ? { codePath: e.turn.codePath } : {}),
								...(typeof e.turn.isCatalogPrompt === "boolean" ? { isCatalogPrompt: e.turn.isCatalogPrompt } : {}),
							}
						: undefined;
				entries.push({
					role: e.role,
					text: e.text,
					...(typeof e.meta === "string" ? { meta: e.meta } : {}),
					...(turn && Object.keys(turn).length ? { turn } : {}),
				});
			}
			if (id && entries.length) {
				out.push({ id, title, updatedAt, ...(ticket ? { ticket } : {}), entries });
			}
		}
		return out.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_THREADS);
	} catch {
		return [];
	}
}

export function writeSavedThreads(
	canonRoot: string,
	threads: readonly SavedThread[],
	storage: Pick<Storage, "setItem" | "removeItem"> = localStorage,
	maxEntryChars = MAX_SAVED_ENTRY_CHARS,
	maxTotalChars = MAX_SAVED_THREADS_CHARS,
) {
	const key = threadStorageKey(canonRoot);
	if (threads.length === 0) {
		try {
			storage.removeItem(key);
		} catch {
			// ignore
		}
		return;
	}
	const candidate = trimThreadsForStorage(threads, maxEntryChars, maxTotalChars).map((t) => ({
		...t,
		entries: [...t.entries],
	}));
	while (candidate.length > 0) {
		try {
			storage.setItem(key, JSON.stringify(candidate));
			return;
		} catch {
			if (candidate.length > 1) {
				candidate.pop();
				continue;
			}
			const only = candidate[0]!;
			if (only.entries.length > 1) {
				only.entries.shift();
				continue;
			}
			const single = only.entries[0];
			if (single && single.text.length > 256) {
				only.entries[0] = { ...single, text: clipSavedText(single.text, Math.floor(single.text.length / 2)) };
				continue;
			}
			try {
				storage.removeItem(key);
			} catch {
				// localStorage unavailable or quota exhausted: ignore cleanly.
			}
			return;
		}
	}
}

function deriveThreadTitle(entries: readonly Entry[]): string {
	const firstUser = entries.find((e) => e.role === "user" && e.text.trim());
	if (!firstUser) return "Agent conversation";
	const clean = firstUser.text.replace(/\s{2}\(with [^)]+\)\s*$/, "").replace(/\s+/g, " ").trim();
	return clean.length > 64 ? `${clean.slice(0, 63)}…` : clean || "Agent conversation";
}

function deriveThreadTicket(entries: readonly Entry[]): string | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const t = entries[i]!.turn?.ticket?.trim();
		if (t) return t;
	}
	return undefined;
}

export const [agent, setAgent] = createStore({
	status: { state: "off" } as AgentStatus,
	models: [] as AgentModel[],
	entries: [] as Entry[],
	threads: [] as SavedThread[],
	activeThreadId: null as string | null,
	busy: false,
	/** Stop was asked for, and the turn has not ended yet. */
	stopping: false,
	/** The kept session the chat continues, if any. */
	chatSession: null as string | null,
});

/**
 * How many times the conversation's session has been ended: a new conversation, another thread, another model,
 * opencode stopped or failed. A turn that was running when that happened still returns its session id, and
 * taking it up again would carry the conversation on in the session that was just ended (on the model that was
 * just changed away from). The panel compares this count from before the turn with the one after.
 */
let chatEpoch = 0;
export const chatSessionEpoch = () => chatEpoch;

/**
 * What the transcript says where a session ended: a note of its own, drawn as a line across the thread (Agent.tsx).
 * A thread that is restored after a reload, or switched to, or carried on after the model was changed or opencode
 * stopped, reads as one conversation, and the next question goes to a session that has seen none of it. Without
 * this line nothing said so, and a follow-up ("do the same for the other one") was answered by a model that had
 * never been told what the first one was.
 */
export const SESSION_BREAK = "A new session starts here: the model does not know the messages above.";
export const isSessionBreak = (entry: { role: Entry["role"]; text: string }) => entry.role === "note" && entry.text === SESSION_BREAK;

/** Whether a session ending now leaves replies on screen that the next one will not know: any since the last such line. */
export function sessionBreakDue(entries: readonly { role: Entry["role"]; text: string }[]): boolean {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i]!;
		if (isSessionBreak(entry)) return false;
		if (entry.role === "agent" && entry.text.trim()) return true;
	}
	return false;
}

/** Ends the conversation's session: the next question starts a new one. What is on screen of the old one is marked off. */
function dropChatSession(s: { chatSession: string | null; entries: Entry[] }, closeRemote = true) {
	const prevSession = s.chatSession;
	s.chatSession = null;
	chatEpoch++;
	if (closeRemote && prevSession) {
		void backend.agent("closeSession", [prevSession]).catch(() => {});
	}
	if (sessionBreakDue(s.entries)) s.entries = [...s.entries, { id: nextEntry++, role: "note", text: SESSION_BREAK }];
}

/** Ends the active chat session so the next turn starts fresh (e.g., after changing `agentModel` in Settings or reopening a workspace). */
export function resetChatSession(closeRemote = true) {
	setAgent((s) => {
		dropChatSession(s, closeRemote);
	});
}

let nextEntry = 1;
/** The reply being written, by session: the entry its text goes into. */
const streaming = new Map<string, number>();
type ActiveTurn = {
	epoch: number;
	workspaceKey: string | null;
	sessionID: string | null;
	channel: "chat" | "automation";
	meta?: EntryMeta;
	streamedEntryId: number | null;
};
/** Active in-flight turn binding metadata and stream state to its workspace + epoch. */
let activeTurn: ActiveTurn | null = null;
/** The turn in flight, from the moment it is asked for (logic.ts). */
const turns = new Turns((sessionID) => backend.agent("interrupt", [sessionID]));

export function addEntry(entry: Omit<Entry, "id">) {
	const id = nextEntry++;
	setAgent((s) => {
		s.entries = [...s.entries.slice(-199), { ...entry, id }];
	});
	return id;
}

function summaryToSavedThread(summary: AgentThreadSummary, existing?: SavedThread): SavedThread {
	return {
		id: summary.id,
		title: summary.title,
		updatedAt: summary.updatedAt,
		...(summary.ticket ? { ticket: summary.ticket } : {}),
		...(summary.model ? { model: summary.model } : {}),
		...(summary.personaId ? { personaId: summary.personaId } : {}),
		...(summary.pinned ? { pinned: true } : {}),
		entryCount: summary.entryCount,
		entries: existing?.entries ?? [],
	};
}

function recordToSavedThread(rec: AgentThreadRecord): SavedThread {
	return {
		id: rec.id,
		title: rec.title,
		updatedAt: rec.updatedAt,
		...(rec.ticket ? { ticket: rec.ticket } : {}),
		...(rec.model ? { model: rec.model } : {}),
		...(rec.personaId ? { personaId: rec.personaId } : {}),
		...(rec.pinned ? { pinned: true } : {}),
		entryCount: rec.entries.length,
		entries: rec.entries.map((e) => ({
			role: e.role,
			text: e.text,
			...(e.meta ? { meta: e.meta } : {}),
			...(e.turn ? { turn: { ...e.turn } } : {}),
		})),
	};
}

/** Hydrates threads from per-workspace SQLite (ADR 0052) and performs one-time migration of legacy localStorage entries. */
async function hydrateWorkspaceThreads(
	canonRoot: string,
	rawRoot: string | undefined,
	seq: number,
	loadSeq: number,
	legacy: SavedThread[],
) {
	try {
		if (legacy.length > 0) {
			await backend.agentThreadsImportLegacy(legacy, rawRoot);
			if (seq !== hydrateSeq || activeWorkspaceKey !== canonRoot) return;
			try {
				localStorage.removeItem(threadStorageKey(canonRoot));
			} catch {
				// ignore storage removal errors
			}
		}
		const summaries = await backend.agentThreadsList(rawRoot);
		if (seq !== hydrateSeq || activeWorkspaceKey !== canonRoot) return;
		if (!Array.isArray(summaries)) return;
		const mergeList = (currentThreads: readonly SavedThread[], loadedRecord?: SavedThread): SavedThread[] => {
			const existingById = new Map(currentThreads.map((t) => [t.id, t]));
			const byId = new Map<string, SavedThread>();
			for (const s of summaries) {
				if (deletedThreadIds.has(s.id)) continue;
				const existing = existingById.get(s.id);
				// Never let a stale SQLite summary clobber newer local metadata (pin/title/updatedAt/entries) mutated while hydration was in flight.
				if (existing && locallyMutatedThreads.has(s.id)) {
					byId.set(s.id, existing);
				} else {
					byId.set(s.id, summaryToSavedThread(s, existing));
				}
			}
			if (loadedRecord && !deletedThreadIds.has(loadedRecord.id)) {
				const existing = existingById.get(loadedRecord.id);
				byId.set(loadedRecord.id, existing && locallyMutatedThreads.has(loadedRecord.id) ? existing : loadedRecord);
			}
			// Preserve any newly created local thread persisted while agentThreadsList was in flight.
			for (const t of currentThreads) {
				if (!deletedThreadIds.has(t.id) && !byId.has(t.id)) byId.set(t.id, t);
			}
			return [...byId.values()]
				.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
				.slice(0, MAX_SQLITE_THREADS);
		};
		const cur = snapshot(agent);
		const merged = mergeList(cur.threads);
		// Only auto-restore the latest SQLite thread into the chat canvas if the user hasn't started typing/sending or switched threads.
		if (
			loadSeq === threadLoadSeq &&
			!cur.busy &&
			cur.entries.length === 0 &&
			!cur.activeThreadId &&
			merged.length > 0 &&
			!deletedThreadIds.has(merged[0]!.id)
		) {
			const loaded = await backend.agentThreadLoad(merged[0]!.id, rawRoot);
			if (seq !== hydrateSeq || activeWorkspaceKey !== canonRoot) return;
			const curAfter = snapshot(agent);
			if (
				loadSeq === threadLoadSeq &&
				!curAfter.busy &&
				curAfter.entries.length === 0 &&
				!curAfter.activeThreadId &&
				loaded &&
				!deletedThreadIds.has(loaded.id) &&
				loaded.entries.length > 0
			) {
				const full = recordToSavedThread(loaded);
				const finalThreads = mergeList(curAfter.threads, full);
				const restored: Entry[] = full.entries.map((e) => ({ ...e, id: nextEntry++ }));
				setAgent((s) => {
					s.threads = finalThreads;
					s.activeThreadId = full.id;
					s.entries = restored;
					dropChatSession(s, false);
				});
				return;
			}
			const finalThreads = mergeList(curAfter.threads);
			setAgent((s) => {
				s.threads = finalThreads;
			});
			return;
		}
		setAgent((s) => {
			s.threads = merged;
		});
	} catch {
		// Backend disconnected or workspace switched mid-hydration: keep legacy localStorage intact so nothing is lost.
	}
}

/** Persists the active thread to per-workspace SQLite (ADR 0052), falling back to localStorage when disconnected. */
export function persistCurrentThread(): Promise<void> {
	if (!activeWorkspaceKey) return Promise.resolve();
	const rootKey = activeWorkspaceKey;
	const expectedRoot = activeRawRoot ?? undefined;
	const cur = snapshot(agent);
	// Never overwrite a thread whose entries are still lazy-loading from SQLite.
	if (loadingThreadId && cur.activeThreadId === loadingThreadId) return Promise.resolve();
	const hasContent = cur.entries.some((e) => (e.role === "user" || e.role === "agent") && e.text.trim().length > 0);
	if (!hasContent) return Promise.resolve();
	const cleanEntries: SavedThreadEntry[] = cur.entries
		.filter((e) => e.text.trim().length > 0)
		.slice(-MAX_SQLITE_ENTRIES)
		.map(({ id: _id, streaming: _s, sessionID: _sid, ...rest }) => ({
			role: rest.role,
			text: rest.text,
			...(rest.meta ? { meta: rest.meta } : {}),
			...(rest.turn ? { turn: { ...rest.turn } } : {}),
		}));
	if (!cleanEntries.length) return Promise.resolve();
	const id = cur.activeThreadId ?? `thr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
	const existing = cur.threads.find((t) => t.id === id);
	const ticket = deriveThreadTicket(cur.entries);
	const model = currentModelNow() || existing?.model;
	const saved: SavedThread = {
		id,
		title: deriveThreadTitle(cur.entries),
		updatedAt: Date.now(),
		...(ticket ? { ticket } : {}),
		...(model ? { model } : {}),
		...(existing?.personaId ? { personaId: existing.personaId } : {}),
		...(existing?.pinned ? { pinned: true } : {}),
		entryCount: cleanEntries.length,
		entries: cleanEntries,
	};
	const others = cur.threads.filter((t) => t.id !== id);
	const next = [saved, ...others]
		.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
		.slice(0, MAX_SQLITE_THREADS);
	deletedThreadIds.delete(id);
	locallyMutatedThreads.add(id);
	setAgent((s) => {
		s.activeThreadId = id;
		s.threads = next;
	});
	// Dispatch synchronously on the current tick (never microtask-deferred) so any subsequent delete/pin/clear
	// queues strictly behind this save on the backend's serialized SQLite queue.
	try {
		return Promise.resolve(backend.agentThreadSave(saved, expectedRoot)).catch(() => {
			if (activeWorkspaceKey === rootKey) writeSavedThreads(rootKey, next);
		});
	} catch {
		if (activeWorkspaceKey === rootKey) writeSavedThreads(rootKey, next);
		return Promise.resolve();
	}
}

/** Flushes the active workspace's conversation thread BEFORE `backend.openFolder()` tears down its SQLite store. */
export function flushCurrentThread(): Promise<void> {
	return persistCurrentThread();
}

/** Canonical key of the workspace whose Agent threads are currently loaded in the store. */
export const activeThreadWorkspaceKey = () => activeWorkspaceKey;

/**
 * Updates the active Agent thread store identity in-place after a live `Save Workspace As…`
 * (keeping the active conversation, entries, session, and in-flight turn intact while pointing
 * subsequent SQLite calls at the newly migrated `.ssl-workspace` DB; Q1).
 */
export function migrateWorkspaceThreadsKey(canonRoot: string, rawRoot: string) {
	if (!canonRoot || canonRoot === activeWorkspaceKey) return;
	activeWorkspaceKey = canonRoot;
	activeRawRoot = rawRoot;
	if (activeTurn) activeTurn.workspaceKey = canonRoot;
	const seq = ++hydrateSeq;
	void hydrateWorkspaceThreads(canonRoot, rawRoot, seq, threadLoadSeq, []);
}

/** Loads saved conversation threads for `canonRoot` on workspace open/switch (without writing outgoing entries into the new workspace). */
export function syncWorkspaceThreads(canonRoot: string | null, rawRoot?: string | null, force = false) {
	if (!force && canonRoot === activeWorkspaceKey) return;
	if (snapshot(agent).busy || turns.busy) {
		void turns.stop().catch(() => {});
		turns.end();
		activeTurn = null;
	}
	loadingThreadId = null;
	deletedThreadIds.clear();
	locallyMutatedThreads.clear();
	turnEpoch++;
	const seq = ++hydrateSeq;
	const loadSeq = ++threadLoadSeq;
	streaming.clear();
	activeWorkspaceKey = canonRoot;
	const curWsKey = workspaceKey(snapshot(state).workspace);
	const resolvedRaw =
		rawRoot ??
		(canonRoot && curWsKey && canonical(curWsKey) === canonRoot
			? curWsKey
			: canonRoot);
	activeRawRoot = resolvedRaw;
	if (!canonRoot) {
		setAgent((s) => {
			s.busy = false;
			s.stopping = false;
			s.threads = [];
			s.activeThreadId = null;
			s.entries = [];
			dropChatSession(s, false);
		});
		return;
	}
	const loaded = readSavedThreads(canonRoot);
	if (loaded.length > 0) {
		const latest = loaded[0]!;
		const restored: Entry[] = latest.entries.map((e) => ({ ...e, id: nextEntry++ }));
		setAgent((s) => {
			s.busy = false;
			s.stopping = false;
			s.threads = loaded;
			s.activeThreadId = latest.id;
			s.entries = restored;
			dropChatSession(s, false);
		});
	} else {
		setAgent((s) => {
			s.busy = false;
			s.stopping = false;
			s.threads = [];
			s.activeThreadId = null;
			s.entries = [];
			dropChatSession(s, false);
		});
	}
	void hydrateWorkspaceThreads(canonRoot, resolvedRaw ?? undefined, seq, loadSeq, loaded);
}

// Tear down any in-flight turn, streaming buffer, pending lazy-load, and chatSession on full workspace resets
// (including same-Primary `[A, B] -> [A, C]` or `A -> A` resets; C2-01). Never cancels a fresh hydration just kicked off.
onWorkspaceFullReset(() => {
	if (snapshot(agent).busy || turns.busy) {
		void turns.stop().catch(() => {});
		turns.end();
		activeTurn = null;
	}
	if (loadingThreadId !== null) {
		loadingThreadId = null;
		threadLoadSeq++;
	}
	turnEpoch++;
	streaming.clear();
	setAgent((s) => {
		s.busy = false;
		s.stopping = false;
		dropChatSession(s, false);
	});
});

/** Switches the conversation view to a previously saved thread from this workspace's History. */
export function switchThread(threadId: string) {
	if (snapshot(agent).busy) return;
	persistCurrentThread();
	const target = snapshot(agent).threads.find((t) => t.id === threadId);
	if (!target) return;
	turnEpoch++;
	const seq = ++threadLoadSeq;
	const rootKey = activeWorkspaceKey;
	const rawRoot = activeRawRoot ?? undefined;
	streaming.clear();
	if (target.entries.length > 0) {
		loadingThreadId = null;
		const restored: Entry[] = target.entries.map((e) => ({ ...e, id: nextEntry++ }));
		setAgent((s) => {
			s.entries = restored;
			s.activeThreadId = target.id;
			dropChatSession(s);
		});
		return;
	}
	loadingThreadId = target.id;
	setAgent((s) => {
		s.entries = [];
		s.activeThreadId = target.id;
		dropChatSession(s);
	});
	void backend
		.agentThreadLoad(target.id, rawRoot)
		.then((rec) => {
			if (seq !== threadLoadSeq || activeWorkspaceKey !== rootKey) return;
			if (loadingThreadId === target.id) loadingThreadId = null;
			if (!rec) {
				setAgent((s) => {
					if (s.activeThreadId === target.id && s.entries.length === 0) s.activeThreadId = null;
				});
				return;
			}
			const full = recordToSavedThread(rec);
			const restored: Entry[] = full.entries.map((e) => ({ ...e, id: nextEntry++ }));
			setAgent((s) => {
				s.threads = s.threads.map((t) => (t.id === full.id ? full : t));
				if (s.activeThreadId === full.id && !s.busy) {
					s.entries = restored;
					dropChatSession(s, false);
				}
			});
		})
		.catch(() => {
			if (seq !== threadLoadSeq || activeWorkspaceKey !== rootKey) return;
			if (loadingThreadId === target.id) loadingThreadId = null;
			setAgent((s) => {
				if (s.activeThreadId === target.id && s.entries.length === 0) s.activeThreadId = null;
			});
		});
}

/** Pins or unpins a saved thread (pinned threads are exempt from automatic pruning and default clear). */
export async function pinThread(threadId: string, pinned: boolean): Promise<boolean> {
	const rootKey = activeWorkspaceKey;
	const rawRoot = activeRawRoot ?? undefined;
	const ok = await backend.agentThreadPin(threadId, pinned, rawRoot).catch(() => false);
	if (!ok || activeWorkspaceKey !== rootKey) return false;
	locallyMutatedThreads.add(threadId);
	setAgent((s) => {
		s.threads = s.threads
			.map((t) => (t.id === threadId ? { ...t, pinned: pinned || undefined } : t))
			.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt);
	});
	return true;
}

/** Deletes a single saved thread from SQLite (or local fallback if absent from SQLite) and local state. */
export async function deleteThread(threadId: string): Promise<boolean> {
	if (snapshot(agent).busy) return false;
	const rootKey = activeWorkspaceKey;
	const rawRoot = activeRawRoot ?? undefined;
	let ok: boolean;
	try {
		ok = await backend.agentThreadDelete(threadId, rawRoot);
	} catch {
		return false;
	}
	if (activeWorkspaceKey !== rootKey || snapshot(agent).busy) return false;
	if (!ok) {
		// Distinguish "already absent from SQLite (e.g. localStorage fallback / pruned)" from a multi-tab workspace mismatch.
		// Never treat a plain Primary root as matching a saved `.ssl-workspace` file with its own DB (C2-05).
		const ws = await backend.workspace().catch(() => null);
		const wsKey = workspaceKey(ws);
		const matchesWs = Boolean(
			ws && ((wsKey && canonical(wsKey) === rootKey) || (!ws.workspaceFile && canonical(ws.root) === rootKey)),
		);
		if (!matchesWs || activeWorkspaceKey !== rootKey || snapshot(agent).busy) return false;
	}
	deletedThreadIds.add(threadId);
	locallyMutatedThreads.delete(threadId);
	if (loadingThreadId === threadId) loadingThreadId = null;
	const cur = snapshot(agent);
	if (cur.activeThreadId === threadId) threadLoadSeq++;
	const next = cur.threads.filter((t) => t.id !== threadId);
	if (rootKey) {
		try {
			if (localStorage.getItem(threadStorageKey(rootKey)) !== null) {
				writeSavedThreads(rootKey, next);
			}
		} catch {
			// ignore localStorage errors
		}
	}
	setAgent((s) => {
		s.threads = next;
		if (s.activeThreadId === threadId) {
			s.activeThreadId = null;
			s.entries = [];
			dropChatSession(s);
		}
	});
	return true;
}

/** Archives the current thread into History and starts a fresh conversation thread. */
export function startNewThread(noteText?: string) {
	if (snapshot(agent).busy) return;
	persistCurrentThread();
	loadingThreadId = null;
	turnEpoch++;
	threadLoadSeq++;
	streaming.clear();
	const entries: Entry[] = noteText ? [{ id: nextEntry++, role: "note", text: noteText }] : [];
	setAgent((s) => {
		s.entries = entries;
		s.activeThreadId = null;
		dropChatSession(s);
	});
}

/** Removes saved threads for the current workspace from SQLite and legacy localStorage. */
export function clearSavedThreads(keepPinned = false) {
	if (snapshot(agent).busy) return;
	const rawRoot = activeRawRoot ?? undefined;
	loadingThreadId = null;
	deletedThreadIds.clear();
	locallyMutatedThreads.clear();
	turnEpoch++;
	hydrateSeq++;
	threadLoadSeq++;
	streaming.clear();
	if (activeWorkspaceKey) {
		try {
			localStorage.removeItem(threadStorageKey(activeWorkspaceKey));
		} catch {
			// ignore
		}
	}
	void backend.agentThreadsClear(keepPinned, rawRoot).catch(() => {});
	setAgent((s) => {
		s.threads = keepPinned ? s.threads.filter((t) => t.pinned) : [];
		if (!keepPinned || !s.threads.some((t) => t.id === s.activeThreadId)) {
			s.activeThreadId = null;
			s.entries = [];
			dropChatSession(s);
		}
	});
}

export function clearEntries() {
	if (snapshot(agent).busy) return;
	turnEpoch++;
	threadLoadSeq++;
	loadingThreadId = null;
	streaming.clear();
	setAgent((s) => {
		s.entries = [];
		s.activeThreadId = null;
		dropChatSession(s);
	});
}

/** For work nobody waits for: a failure is shown and written to Output, never dropped. */
export const safely = <T>(what: string, work: () => T | Promise<T>, failed?: (message: string) => void) => attempt(what, work, { notify, log }, failed);

const finishStreaming = (sid: string) => {
	const id = streaming.get(sid);
	if (id !== undefined) {
		setAgent((s) => {
			const hit = s.entries.find((e) => e.id === id);
			if (hit) hit.streaming = false;
		});
		streaming.delete(sid);
	}
};

on("agent", ({ type, data }) => {
	const d = data as any;
	if (type === "status") {
		const nextStatus = d as AgentStatus;
		setAgent((s) => {
			s.status = nextStatus;
			if (nextStatus?.state === "off" || nextStatus?.state === "failed") dropChatSession(s, false);
		});
		return;
	}
	// Drop late streaming/tool events from an older turn epoch or another workspace.
	const turnMatches = activeTurn !== null && activeTurn.epoch === turnEpoch && activeTurn.workspaceKey === activeWorkspaceKey;
	if (!turnMatches) return;
	const eventSid = typeof d?.sessionID === "string" && d.sessionID ? d.sessionID : "";
	if (type === "session" && eventSid && activeTurn) {
		const prevSid = activeTurn.sessionID;
		if (!prevSid || prevSid !== eventSid) {
			activeTurn.sessionID = eventSid;
			turns.rebind(prevSid, eventSid);
		} else {
			turns.event(type, d);
		}
		return;
	}
	// Drop late deltas/events belonging to a previous session once the active turn is bound to a sessionID.
	if (eventSid && activeTurn?.sessionID && eventSid !== activeTurn.sessionID) return;
	// Drop pre-session late events from an earlier session before the active turn receives its own `session` event.
	if (eventSid && activeTurn && !activeTurn.sessionID) return;
	turns.event(type, d);
	// Automated workflow turns (Tidy, Plan stages) stay isolated from the user's interactive Agent Chat thread.
	if (activeTurn?.channel === "automation") {
		if (type === "guard") {
			log(`Stopped automated turn: the agent reached for ${d?.tool}, which opencode runs without asking permission.`, "agent", "error");
		}
		return;
	}
	if (type === "guard") {
		if (eventSid) finishStreaming(eventSid);
		addEntry({ role: "note", text: `Stopped the turn: the agent reached for ${d?.tool}, which opencode runs without asking permission.`, sessionID: d?.sessionID });
	} else if (type === "session.text.delta") {
		if (typeof d?.delta !== "string" || !d.delta) return;
		const sid = eventSid;
		let id = streaming.get(sid);
		if (id === undefined) {
			id = addEntry({ role: "agent", text: "", sessionID: sid || undefined, streaming: true, ...(activeTurn?.meta ? { turn: activeTurn.meta } : {}) });
			streaming.set(sid, id);
		}
		if (activeTurn) activeTurn.streamedEntryId = id;
		setAgent((s) => {
			const hit = s.entries.find((e) => e.id === id);
			if (hit) hit.text += d.delta;
		});
	} else if (type === "session.tool.called") {
		// Close any pre-tool streaming bubble so post-tool text renders chronologically below the tool note.
		finishStreaming(eventSid);
		addEntry({ role: "note", text: `tool: ${d?.input?.code ? "execute (code)" : (JSON.stringify(d?.input) ?? "").slice(0, 120)}`, sessionID: d?.sessionID });
	} else if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type)) {
		finishStreaming(eventSid);
	}
});

/**
 * What the panel shows when it opens is what is so: a page that was reloaded,
 * or a second window, finds opencode as the app left it, already running or not.
 */
export async function resume() {
	if (snapshot(agent).status.state !== "off") return;
	await safely("opencode's state could not be read", async () => {
		const status = (await backend.agent("status", [])) as AgentStatus;
		// A turn may have started it meanwhile; what that set stands.
		if (snapshot(agent).status.state !== "off" || status.state === "off") return;
		if (status.state === "failed") {
			setAgent((s) => {
				s.status = status;
				dropChatSession(s);
			});
		} else {
			setAgent((s) => {
				s.status = status;
			});
			if (status.state === "ready") {
				const models = (await backend.agent("models", [])) as AgentModel[];
				setAgent((s) => {
					s.models = models;
				});
			}
		}
	});
}

let startingPromise: Promise<void> | null = null;

export async function start() {
	if (startingPromise) return startingPromise;
	startingPromise = (async () => {
		try {
			const status = (await backend.agent("start", [])) as AgentStatus;
			if (status.state === "off" || status.state === "failed") {
				setAgent((s) => {
					s.status = status;
					dropChatSession(s, false);
				});
				if (status.message) log(`opencode ${status.state}: ${status.message}`, "agent", status.state === "failed" ? "error" : "info");
			} else if (status.state === "ready") {
				const models = (await backend.agent("models", [])) as AgentModel[];
				setAgent((s) => {
					s.status = status;
					s.models = models;
				});
				log(`opencode ready${status.version ? ` (${status.version})` : ""}: ${models.length} model${models.length === 1 ? "" : "s"} available.`, "agent", "info");
			} else {
				setAgent((s) => {
					s.status = status;
				});
			}
		} catch (e) {
			// The panel shows the message under the status line; Output keeps it.
			setAgent((s) => {
				s.status = { state: "failed", message: errorText(e) };
				dropChatSession(s, false);
			});
			log(`opencode did not start: ${errorText(e)}`, "agent", "error");
		} finally {
			startingPromise = null;
		}
	})();
	return startingPromise;
}

/** Stops the opencode server (not one reply: that is `interrupt`). */
export async function stop() {
	await safely("opencode did not stop", async () => {
		const status = (await backend.agent("stop", [])) as AgentStatus;
		setAgent((s) => {
			s.status = status;
			dropChatSession(s, false);
		});
	});
}

/** Recomputes each listed model's `local` flag reactively from `LOCAL_PROVIDERS` + current `agentOwnModels` so Settings edits take effect immediately. */
export function effectiveAgentModels(models: readonly AgentModel[], ownModels?: readonly string[]): AgentModel[] {
	return models
		.map((m) => ({ ...m, local: isLocalModelRef(`${m.providerID}/${m.id}`, ownModels) }))
		.sort((a, b) => Number(b.local) - Number(a.local) || a.providerID.localeCompare(b.providerID) || a.name.localeCompare(b.name));
}

/** Reactive current model ref for Solid 2.0 JSX/memos (subscribes to `state.settings.agentModel`, `agentOwnModels`, and `agent.models`). */
export const currentModel = () => {
	const configured = state.settings.agentModel;
	if (configured) return configured;
	const list = effectiveAgentModels(agent.models, state.settings.agentOwnModels);
	const local = list.find((m) => m.local && m.tools) ?? list.find((m) => m.local);
	return local ? `${local.providerID}/${local.id}` : "";
};

/** Imperative snapshot of the current model ref for event handlers and async flows. */
export const currentModelNow = () => {
	const curSettings = snapshot(state).settings;
	const configured = curSettings.agentModel;
	if (configured) return configured;
	const list = effectiveAgentModels(snapshot(agent).models, curSettings.agentOwnModels);
	const local = list.find((m) => m.local && m.tools) ?? list.find((m) => m.local);
	return local ? `${local.providerID}/${local.id}` : "";
};

/** Says whether the model was saved. False: the user backed out or saving failed, and the model in use has not changed. */
export async function chooseModel(ref: string): Promise<boolean> {
	const effective = effectiveAgentModels(snapshot(agent).models, snapshot(state).settings.agentOwnModels);
	const decision = await decideModel(ref, effective, choose);
	if (!decision) return false;
	const chosen = decision.model;
	if (decision.own && chosen) {
		const savedOwn = await saveSetting({ agentOwnModels: [...new Set([...(snapshot(state).settings.agentOwnModels ?? []), chosen])] });
		if (!savedOwn) return false;
	}
	// `agentModel` is a user-only setting (workspace saves strip USER_ONLY_SETTINGS).
	// An empty choice takes the setting out, so the default model shows through.
	const savedModel = await saveSetting({ agentModel: chosen || null }, "user");
	if (!savedModel) return false;
	// The setting is saved, so the model has changed: the session that ran on the one before ends here, before
	// anything else is asked of opencode. It used to end only once the list of models had been read again, and
	// where that reading failed the list showed the new model, the toast said the model was not changed, and the
	// next question went on in the old session, on the old model: one that may cost money, and that nothing showed.
	setAgent((s) => {
		dropChatSession(s);
	});
	// The list is read again for what the change did to it (a model marked as the user's own now counts as local).
	// Not read, it stays as it was, and that is said for what it is: the model is changed all the same.
	await safely("The model was changed, but the list of models could not be read again", async () => {
		const models = (await backend.agent("models", [])) as AgentModel[];
		setAgent((s) => {
			s.models = models;
		});
	});
	return true;
}

/** One prompt; streams into the conversation (unless `channel: "automation"`); returns the reply. */
export async function ask(
	text: string,
	options: {
		title?: string;
		skills?: string[];
		show?: string;
		keep?: boolean;
		sessionID?: string;
		toolLimit?: number;
		turn?: EntryMeta;
		channel?: "chat" | "automation";
	} = {},
): Promise<AgentReply | null> {
	if (snapshot(agent).busy) {
		notify("The agent is still working on the last request.");
		return null;
	}
	const channel = options.channel ?? "chat";
	const curWsKey = workspaceKey(snapshot(state).workspace);
	if (activeWorkspaceKey === null && curWsKey) {
		syncWorkspaceThreads(canonical(curWsKey), curWsKey);
	}
	if (channel === "chat") {
		threadLoadSeq++;
		// If the user sends while a lazy-loaded SQLite thread hasn't arrived yet, start a new thread instead of overwriting its history.
		if (loadingThreadId && snapshot(agent).activeThreadId === loadingThreadId) {
			loadingThreadId = null;
			setAgent((s) => {
				s.activeThreadId = null;
			});
		}
	}
	const myWorkspace = activeWorkspaceKey;
	const myEpoch = ++turnEpoch;
	const turnState: ActiveTurn = {
		epoch: myEpoch,
		workspaceKey: myWorkspace,
		sessionID: options.sessionID ?? null,
		channel,
		meta: options.turn,
		streamedEntryId: null,
	};
	const stillCurrent = () => turnEpoch === myEpoch && activeWorkspaceKey === turnState.workspaceKey;
	setAgent((s) => {
		s.busy = true;
	});
	activeTurn = turnState;
	turns.begin(options.sessionID);
	if (channel === "chat") {
		addEntry({ role: "user", text: options.show ?? text, ...(options.turn ? { turn: options.turn } : {}) });
	}
	try {
		if (snapshot(agent).status.state !== "ready") await start();
		if (!stillCurrent()) return null;
		const statusNow = snapshot(agent).status;
		if (statusNow.state !== "ready") {
			const msg = statusNow.message || "opencode is not ready.";
			if (channel === "chat") addEntry({ role: "note", text: `failed: ${msg}` });
			log(`agent turn failed: ${msg}`, "agent", "error");
			return null;
		}
		const reply = (await backend.agent("ask", [{ text, title: options.title, skills: options.skills, keep: options.keep, sessionID: options.sessionID, toolLimit: options.toolLimit }])) as AgentReply;
		if (!stillCurrent()) return null;
		const cost = reply.cost ? `, cost ${reply.cost}` : "";
		const outcome = reply.outcome === "interrupted" && turns.stopping ? "stopped by you" : reply.outcome;
		if (channel === "chat") {
			if (turnState.streamedEntryId === null && typeof reply.text === "string" && reply.text.length > 0) {
				addEntry({ role: "agent", text: reply.text, sessionID: reply.sessionID, ...(options.turn ? { turn: options.turn } : {}) });
			}
			addEntry({ role: "note", text: `${outcome} · ${reply.tokens?.input ?? 0} in / ${reply.tokens?.output ?? 0} out tokens${cost}${reply.error ? ` · ${reply.error}` : ""}` });
			// A local model's context drops what does not fit without a word: the reply then answers a question it only half saw.
			const cut = cutNote(looksCut(text.length, reply.tokens?.input ?? 0), Boolean(options.sessionID));
			if (cut) addEntry({ role: "note", text: cut });
		} else {
			log(
				`${options.show ?? options.title ?? "Automated agent turn"}: ${outcome} · ${reply.tokens?.input ?? 0} in / ${reply.tokens?.output ?? 0} out tokens${cost}${reply.error ? ` · ${reply.error}` : ""}`,
				"agent",
				reply.outcome !== "succeeded" && outcome !== "stopped by you" ? "error" : "info",
			);
		}
		// A turn that did not finish is kept in Output too: the conversation can be cleared, and the reason is what gets fixed.
		if (channel === "chat" && reply.outcome !== "succeeded" && outcome !== "stopped by you") log(`agent turn ${reply.outcome}${reply.error ? `: ${reply.error}` : ""}`);
		return reply;
	} catch (e) {
		if (stillCurrent() && channel === "chat") addEntry({ role: "note", text: `failed: ${errorText(e)}` });
		log(`agent request failed: ${errorText(e)}`, "agent", "error");
		return null;
	} finally {
		const isOwnTurn = activeTurn === turnState;
		if (isOwnTurn) {
			turns.end();
			activeTurn = null;
		}
		// A turn that ended without its closing event (a lost stream) must not stay marked as being written.
		if (stillCurrent()) {
			const ids = [...streaming.values()];
			if (ids.length) {
				setAgent((s) => {
					for (const id of ids) {
						const hit = s.entries.find((e) => e.id === id);
						if (hit) hit.streaming = false;
					}
				});
			}
			streaming.clear();
		}
		if (isOwnTurn || stillCurrent()) {
			setAgent((s) => {
				s.busy = false;
				s.stopping = false;
			});
		}
		if (stillCurrent() && channel === "chat") persistCurrentThread();
	}
}

/**
 * Stops the reply in flight, from the moment it was asked for: before opencode
 * has a session for it, the stop is remembered and sent as soon as it has one.
 */
export async function interrupt() {
	if (!turns.busy) return;
	const first = !turns.stopping;
	const turnAtStart = activeTurn;
	const channel = turnAtStart?.channel ?? "chat";
	setAgent((s) => {
		s.stopping = true;
	});
	const result = await turns.stop();
	// The turn may have ended while the interrupt was on its way.
	setAgent((s) => {
		s.stopping = turns.stopping;
	});
	if (result === "waiting" && first && turns.stopping && activeTurn === turnAtStart) {
		const message = "Stopping: opencode has not started on this request yet. It will be stopped as soon as it does.";
		if (channel === "automation") log(message, "agent", "info");
		else addEntry({ role: "note", text: message });
	}
}
