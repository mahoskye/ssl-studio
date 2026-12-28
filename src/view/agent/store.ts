// The Agent panel's state: opencode's status, models, the conversation.
import { createSignal, createStore, snapshot } from "solid-js";
import { isLocalModelRef, parseModelRef } from "../../shared/agentModels";
import { contextBudget, SMALL_BUDGET, type ContextBudget } from "../../shared/contextBudget";
import type {
	AgentFormPrompt,
	AgentModel,
	AgentPermissionProfile,
	AgentPermissionPrompt,
	AgentReply,
	AgentStatus,
	AgentThreadRecord,
	AgentThreadSummary,
} from "../../shared/protocol";
import { isEditorTool } from "../../shared/editorTools";
import { triesAgain, whyFailed } from "../../shared/modelTrouble";
import { backend, on } from "../backend";
import { canonical, log, notify, onWorkspaceFullReset, saveSetting, state, workspaceKey } from "../state";
import { choose } from "../dialogs";
import { looksCut } from "../plan/assist";
import { isWork, questionParts, TURN_ENDED, type StepKind } from "./feed";
import { attempt, CLOSING_WORDS, cutNote, decideModel, errorText, turnNote, Turns } from "./logic";

export type EntryMeta = {
	ticket?: string;
	codePath?: string;
	/** The part of that file which went with the question, when it was not all of it: "procedure DaysLeft, lines 40-58". */
	codePart?: string;
	isCatalogPrompt?: boolean;
};

export type Entry = {
	id: number;
	role: "user" | "agent" | "note";
	text: string;
	reasoning?: string;
	sessionID?: string;
	streaming?: boolean;
	/** Which step of the agent a note is (feed.ts). */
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
/** What a conversation holds, on screen and kept. A long turn of the agent is a hundred steps and more. */
const MAX_SQLITE_ENTRIES = 500;
export const MAX_SAVED_ENTRY_CHARS = 16_000;
export const MAX_SAVED_THREADS_CHARS = 256_000;
const TRUNC_SUFFIX = "\n… (truncated)";
const threadStorageKey = (canonRoot: string) => `agent.threads.v1:${canonRoot}`;

let activeWorkspaceKey: string | null = null;
let activeRawRoot: string | null = null;
/** Thread ID currently awaiting lazy SQLite load so an early `ask()` never saves empty entries over its full history. */
let loadingThreadId: string | null = null;
/** Active thread ID superseded by a sibling tab's newer SQLite save; never write stale local entries over it (C3-P2-01). */
let peerStaleActiveThreadId: string | null = null;
/** Active thread ID freshly reloaded from a sibling tab's save with zero local edits yet; skip redundant save on switch (C3-P2-01). */
let peerSyncedCleanThreadId: string | null = null;
/** Monotonic epoch incremented on workspace switches / conversation resets so late turn events never bleed across workspaces. */
let turnEpoch = 0;
/** Monotonic counter for workspace-level SQLite thread list hydration (bumped only on workspace switch / history clear). */
let hydrateSeq = 0;
/** Monotonic counter for per-thread lazy-load / auto-restore (bumped on thread switch, new/clear conversation, or chat ask). */
let threadLoadSeq = 0;

type ThreadSyncState = {
	/** True while a peer `clear`, local `clearSavedThreads(true)`, or migration reconcile awaits `agentThreadsList()` confirmation (C3-P4-02, C3-P4-03). */
	peerClearPending: boolean;
	/** True while a `refreshWorkspaceThreadsFromPeer()` list RPC is in flight for this epoch (C3-P5-01). */
	peerRefreshInFlight: boolean;
	/** True if a peer list refresh overlapped an in-flight local `clearSavedThreads()` RPC (C3-P7-02). */
	sawPeerDuringClear: boolean;
	/** Monotonic counter incremented on local/peer clears within this epoch so pre-clear async `pinThread` cannot pollute `locallyMutatedThreads` (C3-P5-03). */
	clearEpoch: number;
	/** Thread IDs deleted in this workspace epoch so an in-flight hydration cannot resurrect them. */
	deletedThreadIds: Set<string>;
	/** Thread IDs mutated locally (saved or pinned) in this workspace epoch so stale SQLite summaries cannot clobber them. */
	locallyMutatedThreads: Set<string>;
	/** Thread IDs whose `pinned` flag was mutated locally by `pinThread()` so content saves never block sibling unpins (C3-P6-02). */
	locallyPinnedThreads: Set<string>;
	/** Per-epoch opaque tokens for in-flight local `pinThread()` RPCs (C3-P6-03, C3-P7-01). */
	pendingPinTokens: Set<symbol>;
	/** Per-epoch map of opaque tokens to `threadId` for in-flight local `deleteThread()` RPCs (C3-P6-01, C3-P7-01, C3-P8-01). */
	pendingDeletes: Map<symbol, string>;
	/** Per-epoch opaque tokens for in-flight local `clearSavedThreads()` RPCs (C3-P7-02). */
	pendingClearTokens: Set<symbol>;
};

const freshSyncState = (): ThreadSyncState => ({
	peerClearPending: false,
	peerRefreshInFlight: false,
	sawPeerDuringClear: false,
	clearEpoch: 0,
	deletedThreadIds: new Set(),
	locallyMutatedThreads: new Set(),
	locallyPinnedThreads: new Set(),
	pendingPinTokens: new Set(),
	pendingDeletes: new Map(),
	pendingClearTokens: new Set(),
});

/** Per-workspace sync state swapped wholesale on workspace switch / migration / full reset so stale RPCs can never corrupt a newer epoch (C3-P7-01). */
let sync: ThreadSyncState = freshSyncState();

function isThreadPendingDelete(s: ThreadSyncState, threadId: string): boolean {
	for (const id of s.pendingDeletes.values()) {
		if (id === threadId) return true;
	}
	return false;
}

/** Merges a full SQLite record into `s.threads`, preserving any newer local `pinThread()` mutation (C3-P8-03). */
function mergeLoadedThread(opSync: ThreadSyncState, full: SavedThread) {
	return (t: SavedThread): SavedThread => {
		if (t.id !== full.id) return t;
		if (opSync.locallyPinnedThreads.has(full.id)) {
			const { pinned: _stalePinned, ...rest } = full;
			return t.pinned ? { ...rest, pinned: true } : rest;
		}
		return full;
	};
}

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
								...(typeof e.turn.codePart === "string" ? { codePart: e.turn.codePart } : {}),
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
	const clean = questionParts(firstUser.text).asked.replace(/\s+/g, " ").trim();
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
	/** When the turn that is out was asked, for how long it has taken. */
	askedAt: 0,
	/** What the agent is writing for the editor just now, if anything. */
	doing: "",
	/** Why the turn that is out gets no answer just now, while the agent's program tries again by itself. */
	trouble: "",
	/** The turn that is out is a plan's, a tidy's or a review's, whose words do not come into this conversation. */
	elsewhere: false,
	/** Work of several turns is under way, such as a build: between two of them nothing else is asked. */
	job: false,
	/** Stop was asked for, and the turn has not ended yet. */
	stopping: false,
	/** The kept session the chat continues, if any. */
	chatSession: null as string | null,
	/** Pending interactive permission requests from opencode (opt-in read-only/interactive profiles). */
	pendingPermissions: [] as AgentPermissionPrompt[],
	/** Pending interactive form/question prompts from opencode. */
	pendingForms: [] as AgentFormPrompt[],
});

/**
 * How many times the conversation's session has been ended: a new conversation, another thread, another model,
 * opencode stopped or failed. A turn that was running when that happened still returns its session id, and
 * taking it up again would carry the conversation on in the session that was just ended (on the model that was
 * just changed away from). The panel compares this count from before the turn with the one after.
 */
let chatEpoch = 0;
const [ended, setEnded] = createSignal(0);
/** Read where something is drawn, it is read again when the session ends: what goes along with a question is drawn from it. */
export const chatSessionEpoch = () => (ended(), chatEpoch);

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
function dropChatSession(
	s: {
		chatSession: string | null;
		entries: Entry[];
		pendingPermissions: AgentPermissionPrompt[];
		pendingForms: AgentFormPrompt[];
	},
	closeRemote = true,
) {
	const prevSession = s.chatSession;
	s.chatSession = null;
	s.pendingPermissions = [];
	s.pendingForms = [];
	setEnded(++chatEpoch);
	if (closeRemote && prevSession) {
		void backend.agent("closeSession", [prevSession]).catch(() => {});
	}
	if (sessionBreakDue(s.entries)) s.entries = [...s.entries, { id: nextEntry++, role: "note", text: SESSION_BREAK }];
}

/** Refreshes the cached model catalog from opencode when ready (e.g. after sibling tab updates `agentOwnModels`; C3-05). */
export async function refreshAgentModels(): Promise<void> {
	if (snapshot(agent).status.state !== "ready") return;
	try {
		const models = (await backend.agent("models", [])) as AgentModel[];
		if (snapshot(agent).status.state === "ready" && Array.isArray(models)) {
			setAgent((s) => {
				s.models = models;
			});
		}
	} catch {
		// Ignore background refresh errors when opencode is stopping or unreachable.
	}
}

/** A model that opencode has not listed in all this time is not waited for again. */
let neverListed = "";
/**
 * Waits until opencode lists the model in use. After a cold start it lists its own first and a configured one seconds
 * later, and what a model can do is known from the list alone: a question asked in between went without the file tools,
 * at the model's own level of thinking and without its size.
 */
export async function modelListed(most = 15_000): Promise<void> {
	const wanted = parseModelRef(currentModelNow())?.normalized;
	const listed = () => !wanted || snapshot(agent).models.some((m) => `${m.providerID}/${m.id}`.toLowerCase() === wanted);
	const until = Date.now() + most;
	while (!listed() && wanted !== neverListed && snapshot(agent).status.state === "ready") {
		if (Date.now() >= until) {
			neverListed = wanted!;
			log(`opencode does not list ${currentModelNow()}: it is asked without the tools for your files.`, "agent", "info");
			return;
		}
		await refreshAgentModels();
		if (!listed()) await new Promise((r) => setTimeout(r, 250));
	}
}

type ActiveTurn = {
	epoch: number;
	workspaceKey: string | null;
	sessionID: string | null;
	channel: "chat" | "automation";
	meta?: EntryMeta;
	streamedEntryId: number | null;
	/** Why the app ended it, where the person did not. */
	ended?: string;
};
/** Active in-flight turn binding metadata and stream state to its workspace + epoch. */
let activeTurn: ActiveTurn | null = null;
/** True when an interactive chat turn (not a background Tidy/Plan automation turn) is actively writing to `agent.entries` (C3-P3-02). */
const isChatBusy = (busy: boolean) => busy && activeTurn?.channel !== "automation";
/** True when `activeThreadId` refers to a persisted thread whose entries are still unloaded (`entries: []`; C3-P4-02). */
function isActiveThreadUnloaded(cur: { activeThreadId: string | null; entries: readonly Entry[]; threads: readonly SavedThread[] }): boolean {
	if (!cur.activeThreadId) return false;
	if (loadingThreadId === cur.activeThreadId) return true;
	if (cur.entries.length > 0) return false;
	const meta = cur.threads.find((t) => t.id === cur.activeThreadId);
	return Boolean(meta && ((meta.entryCount ?? 0) > 0 || meta.entries.length > 0));
}

/** Arms `peerClearPending` and detaches any unmutated live interactive chat turn so finishing never drops its reply or resurrects a cleared thread (C3-P4-03, C3-P7-03, C3-P8-02). */
function armPeerClearPending(opSync: ThreadSyncState) {
	opSync.peerClearPending = true;
	const cur = snapshot(agent);
	if (isChatBusy(cur.busy) && cur.activeThreadId && !opSync.locallyMutatedThreads.has(cur.activeThreadId)) {
		const prevId = cur.activeThreadId;
		if (loadingThreadId === prevId) loadingThreadId = null;
		if (peerStaleActiveThreadId === prevId) peerStaleActiveThreadId = null;
		if (peerSyncedCleanThreadId === prevId) peerSyncedCleanThreadId = null;
		setAgent((s) => {
			if (s.activeThreadId === prevId) s.activeThreadId = null;
		});
	}
}

/** Refreshes `agent.threads` when a sibling browser tab mutates SQLite threads (C3-11). */
async function refreshWorkspaceThreadsFromPeer(
	canonRoot: string,
	rawRoot: string | undefined,
	action: "save" | "pin" | "delete" | "clear" | "import",
	threadId?: string,
) {
	const opSync = sync;
	const seq = ++hydrateSeq;
	opSync.peerRefreshInFlight = true;
	if (opSync.pendingClearTokens.size > 0) {
		// A peer refresh overlapped an in-flight local `agentThreadsClear` RPC; arm `peerClearPending`,
		// detach any unmutated busy interactive chat turn, and let clear's `.finally()` run an authoritative post-clear reconcile (C3-P7-02, C3-P8-02).
		opSync.sawPeerDuringClear = true;
		armPeerClearPending(opSync);
	}
	try {
		const summaries = await backend.agentThreadsList(rawRoot);
		if (opSync !== sync || seq !== hydrateSeq || activeWorkspaceKey !== canonRoot || !Array.isArray(summaries)) return;
		const hadPendingClear = opSync.peerClearPending || action === "clear";
		// Never clear `peerClearPending` while a local `agentThreadsClear` RPC is still in flight (C3-P7-02).
		if (opSync.pendingClearTokens.size === 0) {
			opSync.peerClearPending = false;
		}
		const cur = snapshot(agent);
		const existingById = new Map(cur.threads.map((t) => [t.id, t]));
		const byId = new Map<string, SavedThread>();
		const summaryIds = new Set<string>();
		for (const s of summaries) {
			if (opSync.deletedThreadIds.has(s.id)) continue;
			summaryIds.add(s.id);
			const existing = existingById.get(s.id);
			// Preserve threads locally mutated (saved or pinned) while `agentThreadsList()` was in flight (C3-P4-03),
			// while still applying authoritative SQLite `pinned` whenever no newer local `pinThread` mutated `pinned` (C3-P6-02).
			if (existing && opSync.locallyMutatedThreads.has(s.id)) {
				if (!opSync.locallyPinnedThreads.has(s.id)) {
					const { pinned: _stalePinned, ...rest } = existing;
					byId.set(s.id, s.pinned ? { ...rest, pinned: true } : rest);
				} else {
					byId.set(s.id, existing);
				}
				continue;
			}
			// Invalidate cached entries on a peer-saved thread (including a peer-superseded active thread) so switching reloads fresh SQLite entries.
			const keepEntries =
				existing &&
				!(action === "save" && threadId === s.id && (cur.activeThreadId !== s.id || peerStaleActiveThreadId === s.id)) &&
				!(hadPendingClear && cur.activeThreadId !== s.id);
			byId.set(s.id, summaryToSavedThread(s, keepEntries ? existing : undefined));
		}
		// Retain threads freshly created or mutated locally in this tab while `agentThreadsList()` was in flight (C3-P4-03).
		for (const t of cur.threads) {
			if (!opSync.deletedThreadIds.has(t.id) && opSync.locallyMutatedThreads.has(t.id) && !byId.has(t.id)) {
				byId.set(t.id, t);
			}
		}
		let reloadSurvivingId: string | null = null;
		if (hadPendingClear && cur.activeThreadId && summaryIds.has(cur.activeThreadId)) {
			// Active thread survived peer clear (e.g., pinned); if unloaded with no in-flight load, trigger a fresh SQLite load (C3-P4-02).
			const survived = byId.get(cur.activeThreadId);
			const hasPersisted = Boolean(survived && ((survived.entryCount ?? 0) > 0 || survived.entries.length > 0));
			if (cur.entries.length === 0 && hasPersisted && loadingThreadId !== cur.activeThreadId && peerStaleActiveThreadId !== cur.activeThreadId) {
				loadingThreadId = cur.activeThreadId;
				reloadSurvivingId = cur.activeThreadId;
			}
		}
		setAgent((s) => {
			s.threads = [...byId.values()]
				.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
				.slice(0, MAX_SQLITE_THREADS);
			// Evict any unmutated `activeThreadId` no longer present in authoritative SQLite summaries (deleted, cleared, or retention-pruned; C3-P8-02).
			if (
				s.activeThreadId &&
				!summaryIds.has(s.activeThreadId) &&
				!opSync.locallyMutatedThreads.has(s.activeThreadId)
			) {
				const goneId = s.activeThreadId;
				threadLoadSeq++;
				if (loadingThreadId === goneId) loadingThreadId = null;
				if (peerStaleActiveThreadId === goneId) peerStaleActiveThreadId = null;
				if (peerSyncedCleanThreadId === goneId) peerSyncedCleanThreadId = null;
				s.activeThreadId = null;
				if (!isChatBusy(s.busy)) {
					s.entries = [];
					dropChatSession(s, false);
				}
			}
		});
		if (reloadSurvivingId) {
			void reloadActiveThreadFromPeer(canonRoot, rawRoot, reloadSurvivingId);
		}
	} catch {
		// Ignore transient peer sync failures.
	} finally {
		if (opSync === sync && seq === hydrateSeq) opSync.peerRefreshInFlight = false;
	}
}

/** Reloads the active thread from SQLite after a sibling tab saved newer turns to it (C3-P2-01, C3-P3-01, C3-P3-02). */
async function reloadActiveThreadFromPeer(canonRoot: string, rawRoot: string | undefined, threadId: string) {
	const opSync = sync;
	const seq = ++threadLoadSeq;
	try {
		const rec = await backend.agentThreadLoad(threadId, rawRoot);
		if (opSync !== sync || seq !== threadLoadSeq || activeWorkspaceKey !== canonRoot) return;
		const cur = snapshot(agent);
		if (cur.activeThreadId !== threadId || isChatBusy(cur.busy)) return;
		if (!rec) {
			if (loadingThreadId === threadId) loadingThreadId = null;
			if (cur.entries.length === 0) {
				if (peerStaleActiveThreadId === threadId) peerStaleActiveThreadId = null;
				setAgent((s) => {
					if (s.activeThreadId === threadId && s.entries.length === 0) s.activeThreadId = null;
				});
			}
			return;
		}
		const full = recordToSavedThread(rec);
		const restored: Entry[] = full.entries.map((e) => ({ ...e, id: nextEntry++ }));
		if (loadingThreadId === threadId) loadingThreadId = null;
		if (peerStaleActiveThreadId === threadId) peerStaleActiveThreadId = null;
		peerSyncedCleanThreadId = threadId;
		setAgent((s) => {
			s.threads = s.threads.map(mergeLoadedThread(opSync, full));
			if (s.activeThreadId === full.id && !isChatBusy(s.busy)) {
				s.entries = restored;
				dropChatSession(s, false);
			}
		});
	} catch {
		// Keep peerStaleActiveThreadId / loadingThreadId set so stale entries never overwrite SQLite on subsequent switch/flush.
	}
}

on("agentThreadsChanged", ({ workspaceId, action, threadId }) => {
	const rootKey = activeWorkspaceKey;
	if (!rootKey) return;
	if (workspaceId && canonical(workspaceId) !== rootKey) return;
	const rawRoot = activeRawRoot ?? undefined;
	const opSync = sync;
	if (action === "delete" && threadId) {
		opSync.deletedThreadIds.add(threadId);
		opSync.locallyMutatedThreads.delete(threadId);
		opSync.locallyPinnedThreads.delete(threadId);
		if (loadingThreadId === threadId) loadingThreadId = null;
		if (peerStaleActiveThreadId === threadId) peerStaleActiveThreadId = null;
		if (peerSyncedCleanThreadId === threadId) peerSyncedCleanThreadId = null;
		const cur = snapshot(agent);
		if (cur.activeThreadId === threadId) threadLoadSeq++;
		setAgent((s) => {
			s.threads = s.threads.filter((t) => t.id !== threadId);
			if (s.activeThreadId === threadId) {
				s.activeThreadId = null;
				if (!isChatBusy(s.busy)) {
					s.entries = [];
					dropChatSession(s, false);
				}
			}
		});
		return;
	}
	if (action === "save" && threadId) {
		opSync.deletedThreadIds.delete(threadId);
		opSync.locallyMutatedThreads.delete(threadId);
		const cur = snapshot(agent);
		if (cur.activeThreadId === threadId) {
			if (isChatBusy(cur.busy)) {
				// Detach this tab's concurrent in-flight chat turn onto a new thread ID AND invalidate cached entries so finishing never clobbers the sibling's save (C3-P3-02).
				if (loadingThreadId === threadId) loadingThreadId = null;
				if (peerStaleActiveThreadId === threadId) peerStaleActiveThreadId = null;
				if (peerSyncedCleanThreadId === threadId) peerSyncedCleanThreadId = null;
				setAgent((s) => {
					if (s.activeThreadId === threadId) s.activeThreadId = null;
					s.threads = s.threads.map((t) => (t.id === threadId ? { ...t, entries: [] } : t));
				});
			} else {
				// Mark stale synchronously BEFORE any await so an immediate switch/startNewThread/flush never writes stale entries back (C3-P2-01, C3-P3-02).
				peerStaleActiveThreadId = threadId;
				peerSyncedCleanThreadId = null;
				setAgent((s) => {
					s.threads = s.threads.map((t) => (t.id === threadId ? { ...t, entries: [] } : t));
				});
				void reloadActiveThreadFromPeer(rootKey, rawRoot, threadId);
			}
		} else {
			setAgent((s) => {
				s.threads = s.threads.map((t) => (t.id === threadId ? { ...t, entries: [] } : t));
			});
		}
	} else if (action === "pin" && threadId) {
		opSync.locallyMutatedThreads.delete(threadId);
		opSync.locallyPinnedThreads.delete(threadId);
	} else if (action === "clear") {
		const cur = snapshot(agent);
		opSync.clearEpoch++;
		opSync.peerClearPending = true;
		opSync.locallyMutatedThreads.clear();
		opSync.locallyPinnedThreads.clear();
		opSync.deletedThreadIds.clear();
		peerSyncedCleanThreadId = null;
		if (isChatBusy(cur.busy)) {
			// Detach a concurrent in-flight chat turn onto a fresh thread ID so finishing never resurrects a cleared thread ID (C3-P4-03).
			if (cur.activeThreadId) {
				const prevId = cur.activeThreadId;
				if (loadingThreadId === prevId) loadingThreadId = null;
				if (peerStaleActiveThreadId === prevId) peerStaleActiveThreadId = null;
				setAgent((s) => {
					if (s.activeThreadId === prevId) s.activeThreadId = null;
				});
			}
		} else if (loadingThreadId && loadingThreadId !== cur.activeThreadId) {
			// Preserve `loadingThreadId` when the active thread is mid-lazy-load (e.g., a pinned thread surviving clear; C3-P4-02).
			loadingThreadId = null;
		}
	}
	void refreshWorkspaceThreadsFromPeer(rootKey, rawRoot, action, threadId);
});

/** Ends the active chat session so the next turn starts fresh (e.g., after changing `agentModel` in Settings or reopening a workspace). */
export function resetChatSession(closeRemote = true) {
	setAgent((s) => {
		dropChatSession(s, closeRemote);
	});
}

let nextEntry = 1;
/** The reply being written, by session: the entry its text goes into. */
const streaming = new Map<string, number>();
/** The turn in flight, from the moment it is asked for (logic.ts). */
const turns = new Turns((sessionID) => backend.agent("interrupt", [sessionID]));

export function addEntry(entry: Omit<Entry, "id">) {
	const id = nextEntry++;
	setAgent((s) => {
		s.entries = [...s.entries.slice(1 - MAX_SQLITE_ENTRIES), { ...entry, id }];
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
	const opSync = sync;
	try {
		if (legacy.length > 0) {
			await backend.agentThreadsImportLegacy(legacy, rawRoot);
			if (opSync !== sync || seq !== hydrateSeq || activeWorkspaceKey !== canonRoot) return;
			try {
				localStorage.removeItem(threadStorageKey(canonRoot));
			} catch {
				// ignore storage removal errors
			}
		}
		const summaries = await backend.agentThreadsList(rawRoot);
		if (opSync !== sync || seq !== hydrateSeq || activeWorkspaceKey !== canonRoot) return;
		if (!Array.isArray(summaries)) return;
		const mergeList = (currentThreads: readonly SavedThread[], loadedRecord?: SavedThread): SavedThread[] => {
			const existingById = new Map(currentThreads.map((t) => [t.id, t]));
			const byId = new Map<string, SavedThread>();
			for (const s of summaries) {
				if (opSync.deletedThreadIds.has(s.id)) continue;
				const existing = existingById.get(s.id);
				// Never let a stale SQLite summary clobber newer local metadata (title/updatedAt/entries) mutated while hydration was in flight,
				// while still applying authoritative SQLite `pinned` whenever no newer local `pinThread` mutated `pinned` (C3-P6-02).
				if (existing && opSync.locallyMutatedThreads.has(s.id)) {
					if (!opSync.locallyPinnedThreads.has(s.id)) {
						const { pinned: _stalePinned, ...rest } = existing;
						byId.set(s.id, s.pinned ? { ...rest, pinned: true } : rest);
					} else {
						byId.set(s.id, existing);
					}
				} else {
					byId.set(s.id, summaryToSavedThread(s, existing));
				}
			}
			if (loadedRecord && !opSync.deletedThreadIds.has(loadedRecord.id)) {
				const existing = existingById.get(loadedRecord.id);
				byId.set(loadedRecord.id, existing && opSync.locallyMutatedThreads.has(loadedRecord.id) ? existing : loadedRecord);
			}
			// Preserve any newly created local thread persisted while agentThreadsList was in flight.
			for (const t of currentThreads) {
				if (!opSync.deletedThreadIds.has(t.id) && !byId.has(t.id)) byId.set(t.id, t);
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
			!isChatBusy(cur.busy) &&
			cur.entries.length === 0 &&
			!cur.activeThreadId &&
			merged.length > 0 &&
			!opSync.deletedThreadIds.has(merged[0]!.id)
		) {
			const loaded = await backend.agentThreadLoad(merged[0]!.id, rawRoot);
			if (opSync !== sync || seq !== hydrateSeq || activeWorkspaceKey !== canonRoot) return;
			const curAfter = snapshot(agent);
			if (
				loadSeq === threadLoadSeq &&
				!isChatBusy(curAfter.busy) &&
				curAfter.entries.length === 0 &&
				!curAfter.activeThreadId &&
				loaded &&
				!opSync.deletedThreadIds.has(loaded.id) &&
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
	const opSync = sync;
	const cur = snapshot(agent);
	// Never overwrite a thread whose entries are still lazy-loading from SQLite, superseded/freshly synced from a sibling tab, mid-delete, or pending peer clear verification (C3-P2-01, C3-P4-02, C3-P4-03, C3-P8-01).
	if (isActiveThreadUnloaded(cur)) return Promise.resolve();
	if (
		cur.activeThreadId &&
		(cur.activeThreadId === peerStaleActiveThreadId ||
			cur.activeThreadId === peerSyncedCleanThreadId ||
			isThreadPendingDelete(opSync, cur.activeThreadId) ||
			(opSync.peerClearPending && !opSync.locallyMutatedThreads.has(cur.activeThreadId)))
	) {
		return Promise.resolve();
	}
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
	opSync.deletedThreadIds.delete(id);
	opSync.locallyMutatedThreads.add(id);
	setAgent((s) => {
		s.activeThreadId = id;
		s.threads = next;
	});
	// Omit `pinned` from SQLite save payload so `pinThread()` / `agentThreadPin()` remains the sole writer of `pinned`
	// and a stale local `existing.pinned` never clobbers a sibling tab's unpin (`agentThreads.ts` preserves `existing?.pinned ?? 0`; C3-P6-02).
	const { pinned: _omitPinned, ...sqlitePayload } = saved;
	// Dispatch synchronously on the current tick (never microtask-deferred) so any subsequent delete/pin/clear
	// queues strictly behind this save on the backend's serialized SQLite queue.
	try {
		return Promise.resolve(backend.agentThreadSave(sqlitePayload, expectedRoot)).catch(() => {
			if (opSync === sync && activeWorkspaceKey === rootKey) writeSavedThreads(rootKey, next);
		});
	} catch {
		if (opSync === sync && activeWorkspaceKey === rootKey) writeSavedThreads(rootKey, next);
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
	const prevSync = sync;
	const hadPendingMutation =
		prevSync.peerClearPending ||
		prevSync.pendingDeletes.size > 0 ||
		prevSync.pendingPinTokens.size > 0 ||
		prevSync.pendingClearTokens.size > 0;
	activeWorkspaceKey = canonRoot;
	activeRawRoot = rawRoot;
	if (activeTurn) activeTurn.workspaceKey = canonRoot;
	// Swap sync state wholesale so settling pre-migration RPCs can never corrupt the migrated epoch (C3-P7-01).
	const nextSync = freshSyncState();
	sync = nextSync;
	const cur = snapshot(agent);
	if (loadingThreadId && loadingThreadId !== cur.activeThreadId) loadingThreadId = null;
	if (peerStaleActiveThreadId && peerStaleActiveThreadId !== cur.activeThreadId) peerStaleActiveThreadId = null;
	if (peerSyncedCleanThreadId && peerSyncedCleanThreadId !== cur.activeThreadId) peerSyncedCleanThreadId = null;
	if (hadPendingMutation) {
		armPeerClearPending(nextSync);
	}
	const curAfterDetach = snapshot(agent);
	const needsActiveReload = Boolean(
		curAfterDetach.activeThreadId &&
			!isChatBusy(curAfterDetach.busy) &&
			(loadingThreadId === curAfterDetach.activeThreadId ||
				peerStaleActiveThreadId === curAfterDetach.activeThreadId ||
				isActiveThreadUnloaded(curAfterDetach)),
	);
	// Always reconcile against the migrated DB without auto-restoring onto an intentionally blank canvas (C3-P5-02, C3-P6-01).
	void refreshWorkspaceThreadsFromPeer(canonRoot, rawRoot, "clear");
	if (needsActiveReload && curAfterDetach.activeThreadId) {
		// Re-dispatch any lazy-load or peer-save reload orphaned by the workspace key change against the migrated DB (C3-P5-02).
		void reloadActiveThreadFromPeer(canonRoot, rawRoot, curAfterDetach.activeThreadId);
	}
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
	peerStaleActiveThreadId = null;
	peerSyncedCleanThreadId = null;
	sync = freshSyncState();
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

/**
 * What the agent was at when the folder was left, a question of the conversation or work of the app's own (a build, a
 * tidy): the backend ends its turn before the view has the new folder. Null again once it has come to its end by itself,
 * as it can while the folder is still being chosen.
 */
let cutOff: "question" | "work" | null = null;
const atWork = () => {
	const { busy, elsewhere, job } = snapshot(agent);
	return busy || turns.busy || job ? (elsewhere || job ? "work" : "question") : null;
};

/** Told before the backend goes to another folder, or none, and with `false` when it stayed where it was. */
export function leavingFolder(leaving = true) {
	cutOff = leaving ? (atWork() ?? cutOff) : null;
}

// Tear down any in-flight turn, streaming buffer, pending lazy-load, and chatSession on full workspace resets
// (including same-Primary `[A, B] -> [A, C]` or `A -> A` resets; C2-01). Never cancels a fresh hydration just kicked off.
onWorkspaceFullReset(() => {
	cutOff = atWork() ?? cutOff;
	if (snapshot(agent).busy || turns.busy) {
		void turns.stop().catch(() => {});
		turns.end();
		activeTurn = null;
	}
	if (cutOff) {
		const there = cutOff === "question" ? " Its conversation is there, with “Ask again”." : "";
		cutOff = null;
		// Once the change of folder is through, which takes what was said until then off the screen.
		queueMicrotask(() => notify(`The agent was still at work in the folder you left, and was stopped.${there}`));
	}
	if (loadingThreadId !== null) {
		loadingThreadId = null;
		threadLoadSeq++;
	}
	if (peerStaleActiveThreadId !== null) {
		peerStaleActiveThreadId = null;
		threadLoadSeq++;
	}
	peerSyncedCleanThreadId = null;
	sync = freshSyncState();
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
	if (isThreadPendingDelete(sync, threadId)) return;
	persistCurrentThread();
	const target = snapshot(agent).threads.find((t) => t.id === threadId);
	if (!target) return;
	peerStaleActiveThreadId = null;
	peerSyncedCleanThreadId = null;
	turnEpoch++;
	const seq = ++threadLoadSeq;
	const rootKey = activeWorkspaceKey;
	const rawRoot = activeRawRoot ?? undefined;
	const opSync = sync;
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
			if (opSync !== sync || seq !== threadLoadSeq || activeWorkspaceKey !== rootKey) return;
			if (loadingThreadId === target.id) loadingThreadId = null;
			if (!rec) {
				if (peerStaleActiveThreadId === target.id) peerStaleActiveThreadId = null;
				if (peerSyncedCleanThreadId === target.id) peerSyncedCleanThreadId = null;
				setAgent((s) => {
					if (s.activeThreadId === target.id && s.entries.length === 0) s.activeThreadId = null;
				});
				return;
			}
			const full = recordToSavedThread(rec);
			const restored: Entry[] = full.entries.map((e) => ({ ...e, id: nextEntry++ }));
			setAgent((s) => {
				s.threads = s.threads.map(mergeLoadedThread(opSync, full));
				if (s.activeThreadId === full.id && !isChatBusy(s.busy)) {
					s.entries = restored;
					dropChatSession(s, false);
				}
			});
		})
		.catch(() => {
			if (opSync !== sync || seq !== threadLoadSeq || activeWorkspaceKey !== rootKey) return;
			if (loadingThreadId === target.id) loadingThreadId = null;
			if (peerStaleActiveThreadId === target.id) peerStaleActiveThreadId = null;
			if (peerSyncedCleanThreadId === target.id) peerSyncedCleanThreadId = null;
			setAgent((s) => {
				if (s.activeThreadId === target.id && s.entries.length === 0) s.activeThreadId = null;
			});
		});
}

/** Pins or unpins a saved thread (pinned threads are exempt from automatic pruning and default clear). */
export async function pinThread(threadId: string, pinned: boolean): Promise<boolean> {
	const rootKey = activeWorkspaceKey;
	const rawRoot = activeRawRoot ?? undefined;
	const opSync = sync;
	const myClearEpoch = opSync.clearEpoch;
	const token = Symbol("pin");
	opSync.pendingPinTokens.add(token);
	let ok = false;
	try {
		ok = await backend.agentThreadPin(threadId, pinned, rawRoot).catch(() => false);
	} finally {
		opSync.pendingPinTokens.delete(token);
	}
	if (
		!ok ||
		opSync !== sync ||
		activeWorkspaceKey !== rootKey ||
		myClearEpoch !== opSync.clearEpoch ||
		opSync.deletedThreadIds.has(threadId) ||
		isThreadPendingDelete(opSync, threadId)
	) {
		return false;
	}
	opSync.locallyMutatedThreads.add(threadId);
	opSync.locallyPinnedThreads.add(threadId);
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
	const opSync = sync;
	const token = Symbol("delete");
	opSync.pendingDeletes.set(token, threadId);
	let ok = false;
	try {
		try {
			ok = await backend.agentThreadDelete(threadId, rawRoot);
		} catch {
			return false;
		}
		if (opSync !== sync || activeWorkspaceKey !== rootKey) return false;
		if (!ok) {
			// Distinguish "already absent from SQLite (e.g. localStorage fallback / pruned)" from a multi-tab workspace mismatch.
			// Never treat a plain Primary root as matching a saved `.ssl-workspace` file with its own DB (C2-05).
			const ws = await backend.workspace().catch(() => null);
			const wsKey = workspaceKey(ws);
			const matchesWs = Boolean(
				ws && ((wsKey && canonical(wsKey) === rootKey) || (!ws.workspaceFile && canonical(ws.root) === rootKey)),
			);
			if (!matchesWs || opSync !== sync || activeWorkspaceKey !== rootKey) return false;
		}
	} finally {
		opSync.pendingDeletes.delete(token);
	}
	// Once SQLite deletion succeeded (or local fallback matched this workspace), always prune local state and detach activeThreadId
	// even if an automation or chat turn started mid-RPC so the deleted thread can never be resurrected (C3-P5-03).
	opSync.deletedThreadIds.add(threadId);
	opSync.locallyMutatedThreads.delete(threadId);
	opSync.locallyPinnedThreads.delete(threadId);
	if (loadingThreadId === threadId) loadingThreadId = null;
	if (peerStaleActiveThreadId === threadId) peerStaleActiveThreadId = null;
	if (peerSyncedCleanThreadId === threadId) peerSyncedCleanThreadId = null;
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
			if (!isChatBusy(s.busy)) {
				s.entries = [];
				dropChatSession(s);
			}
		}
	});
	return true;
}

/** Archives the current thread into History and starts a fresh conversation thread. */
export function startNewThread(noteText?: string) {
	if (snapshot(agent).busy) return;
	persistCurrentThread();
	loadingThreadId = null;
	peerStaleActiveThreadId = null;
	peerSyncedCleanThreadId = null;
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
	const rootKey = activeWorkspaceKey;
	const rawRoot = activeRawRoot ?? undefined;
	const opSync = sync;
	const cur = snapshot(agent);
	const keptThreads = keepPinned ? cur.threads.filter((t) => t.pinned) : [];
	const survivingActiveId =
		keepPinned && cur.activeThreadId && keptThreads.some((t) => t.id === cur.activeThreadId)
			? cur.activeThreadId
			: null;
	const needPostClearReconcile =
		keepPinned && (opSync.peerClearPending || opSync.peerRefreshInFlight || opSync.pendingPinTokens.size > 0);
	opSync.clearEpoch++;
	hydrateSeq++;
	opSync.peerRefreshInFlight = false;
	if (!survivingActiveId) {
		loadingThreadId = null;
		peerStaleActiveThreadId = null;
		peerSyncedCleanThreadId = null;
		turnEpoch++;
		threadLoadSeq++;
		streaming.clear();
	} else {
		// Preserve active-thread lazy-load / peer-stale / peer-clean guards and in-flight threadLoadSeq for the surviving pinned thread (C3-P5-01).
		if (loadingThreadId && loadingThreadId !== survivingActiveId) loadingThreadId = null;
		if (peerStaleActiveThreadId && peerStaleActiveThreadId !== survivingActiveId) peerStaleActiveThreadId = null;
		if (peerSyncedCleanThreadId && peerSyncedCleanThreadId !== survivingActiveId) peerSyncedCleanThreadId = null;
	}
	if (!keepPinned) {
		opSync.peerClearPending = false;
		opSync.sawPeerDuringClear = false;
		opSync.deletedThreadIds.clear();
		opSync.locallyMutatedThreads.clear();
		opSync.locallyPinnedThreads.clear();
	} else if (needPostClearReconcile) {
		// Any prior save/pin serialized ahead of `agentThreadsClear(true)` in SQLite; clear pre-clear local mutation flags so post-clear reconcile is authoritative (C3-P6-03).
		opSync.peerClearPending = true;
		opSync.locallyMutatedThreads.clear();
		opSync.locallyPinnedThreads.clear();
	} else {
		const keptIds = new Set(keptThreads.map((t) => t.id));
		for (const id of [...opSync.locallyMutatedThreads]) {
			if (!keptIds.has(id)) opSync.locallyMutatedThreads.delete(id);
		}
		for (const id of [...opSync.locallyPinnedThreads]) {
			if (!keptIds.has(id)) opSync.locallyPinnedThreads.delete(id);
		}
	}
	if (rootKey) {
		try {
			if (keepPinned && keptThreads.length > 0 && localStorage.getItem(threadStorageKey(rootKey)) !== null) {
				writeSavedThreads(rootKey, keptThreads);
			} else {
				localStorage.removeItem(threadStorageKey(rootKey));
			}
		} catch {
			// ignore
		}
	}
	const clearToken = Symbol("clear");
	opSync.pendingClearTokens.add(clearToken);
	const finishClear = () => {
		opSync.pendingClearTokens.delete(clearToken);
		// Always reconcile in `.finally()` (even on RPC rejection or after interleaved peer refreshes) so `peerClearPending` stays armed during reconcile and SQLite wins (C3-P5-01, C3-P7-02, C3-P8-02).
		if (
			opSync === sync &&
			rootKey &&
			activeWorkspaceKey === rootKey &&
			opSync.pendingClearTokens.size === 0 &&
			(needPostClearReconcile || opSync.sawPeerDuringClear || opSync.peerClearPending)
		) {
			opSync.sawPeerDuringClear = false;
			armPeerClearPending(opSync);
			void refreshWorkspaceThreadsFromPeer(rootKey, rawRoot, "clear");
		}
	};
	let dispatchedClear = false;
	try {
		const clearPromise = Promise.resolve(backend.agentThreadsClear(keepPinned, rawRoot));
		dispatchedClear = true;
		void clearPromise.catch(() => {}).finally(finishClear);
	} catch {
		if (!dispatchedClear) finishClear();
	}
	setAgent((s) => {
		s.threads = keepPinned ? s.threads.filter((t) => t.pinned) : [];
		if (!survivingActiveId) {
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
	peerStaleActiveThreadId = null;
	peerSyncedCleanThreadId = null;
	streaming.clear();
	setAgent((s) => {
		s.entries = [];
		s.activeThreadId = null;
		dropChatSession(s);
	});
}

/** For work nobody waits for: a failure is shown and written to Output, never dropped. */
export const safely = <T>(what: string, work: () => T | Promise<T>, failed?: (message: string) => void) => attempt(what, work, { notify, log }, failed);

/** The tools the turn has called, by the id of the call. */
const toolNames = new Map<string, string>();
/** What is said while the agent writes a call out, which for a new file takes a while. */
const DOING: Record<string, string> = { editor_edit: "Writing a change…", editor_create: "Writing a new file…" };

/** The same for what the app does for it, as long as that takes. */
export const doingNow = (what: string) =>
	setAgent((s) => {
		if (s.busy) s.doing = what;
	});

/** The files that the turn could not change, as the person was typing in them. */
const left = new Set<string>();
/** How long after a new try a model's server that says nothing is taken to have the question. A test makes it short. */
export const patience = { reached: 10_000 };
let reachedAfter: ReturnType<typeof setTimeout> | undefined;
/** Notes a file as that, or that it was changed after all. */
export const notMade = (rel: string, isLeft = true) => void (isLeft ? left.add(rel) : left.delete(rel));

/** Whether a question of the conversation is out: only then does the agent work in the editors. */
const chatIsOut = () => activeTurn !== null && activeTurn.channel !== "automation" && activeTurn.epoch === turnEpoch;

/** The turn that may work in the editors now: none once it is being stopped. Compared with what it was when a call came. */
export const turnInEditors = (sessionID?: string): object | null => (chatIsOut() && !turns.stopping && (!sessionID || !activeTurn!.sessionID || activeTurn!.sessionID === sessionID) ? activeTurn : null);

/**
 * What the agent did in the editors, as a note of the conversation: what it writes after that stands below it. `was` is
 * an earlier note that this one is one step further than: it is written over while nothing was said since. Gives the
 * note's id.
 */
export function editorStep(text: string, kind: StepKind, was?: number): number | undefined {
	if (!chatIsOut()) return;
	if (was !== undefined && sameStretch(was)) {
		setAgent((s) => {
			const hit = s.entries.find((e) => e.id === was);
			if (hit) hit.text = text;
		});
		return was;
	}
	if (activeTurn?.sessionID) finishStreaming(activeTurn.sessionID);
	return addEntry({ role: "note", text, meta: `step:${kind}`, ...(activeTurn?.sessionID ? { sessionID: activeTurn.sessionID } : {}) });
}

/** Whether a note stands in the stretch of work that the conversation ends with. */
export function sameStretch(id: number): boolean {
	const entries = snapshot(agent).entries;
	for (let i = entries.length - 1; i >= 0 && isWork(entries[i]!); i--) if (entries[i]!.id === id) return true;
	return false;
}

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
	if (type === "models.updated") {
		void refreshAgentModels();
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
	// Of any turn: a plan's or a review's waits for the same server.
	if (type === "session.retry.scheduled") {
		const said = typeof d?.error === "string" ? d.error : "";
		log(`the model did not answer (attempt ${d?.attempt ?? 1}): ${said || "no reason given"}`, "agent", "error");
		clearTimeout(reachedAfter);
		setAgent((s) => {
			s.trouble = triesAgain(said, d?.attempt);
		});
		return;
	}
	if (agent.trouble) {
		const answers = () => setAgent((s) => void (s.trouble = ""));
		if (/^session\.(?:reasoning|text|tool)\./.test(type)) answers();
		else if (type === "session.step.started") {
			// A server that is away says so within seconds. One that has taken the question reads it first, for minutes maybe.
			clearTimeout(reachedAfter);
			reachedAfter = setTimeout(answers, patience.reached);
		}
	}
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
	} else if (type === "permission.asked") {
		const req = d as AgentPermissionPrompt;
		if (!req?.id || !req?.sessionID) return;
		setAgent((s) => {
			if (!s.pendingPermissions.some((p) => p.id === req.id && p.sessionID === req.sessionID)) {
				s.pendingPermissions.push(req);
			}
		});
	} else if (type === "permission.replied") {
		const reqId = typeof d?.requestID === "string" ? d.requestID : typeof d?.id === "string" ? d.id : "";
		if (reqId) {
			setAgent((s) => {
				s.pendingPermissions = s.pendingPermissions.filter((p) => p.id !== reqId);
			});
		}
	} else if (type === "form.created") {
		const form = d as AgentFormPrompt;
		if (!form?.id || !form?.sessionID) return;
		setAgent((s) => {
			if (!s.pendingForms.some((f) => f.id === form.id && f.sessionID === form.sessionID)) {
				s.pendingForms.push(form);
			}
		});
	} else if (type === "form.replied" || type === "form.cancelled") {
		const formId = typeof d?.formID === "string" ? d.formID : typeof d?.id === "string" ? d.id : "";
		if (formId) {
			setAgent((s) => {
				s.pendingForms = s.pendingForms.filter((f) => f.id !== formId);
			});
		}
	} else if (type === "session.reasoning.delta") {
		if (typeof d?.delta !== "string" || !d.delta) return;
		const sid = eventSid;
		let id = streaming.get(sid);
		if (id === undefined) {
			id = addEntry({ role: "agent", text: "", reasoning: "", sessionID: sid || undefined, streaming: true, ...(activeTurn?.meta ? { turn: activeTurn.meta } : {}) });
			streaming.set(sid, id);
		}
		if (activeTurn) activeTurn.streamedEntryId = id;
		setAgent((s) => {
			const hit = s.entries.find((e) => e.id === id);
			if (hit) hit.reasoning = (hit.reasoning ?? "") + d.delta;
		});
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
	} else if (type === "session.tool.input.started") {
		// Only here does opencode say which tool it is.
		if (typeof d?.id === "string") toolNames.set(d.id, String(d.name ?? ""));
		finishStreaming(eventSid);
		setAgent((s) => {
			s.doing = DOING[String(d?.name)] ?? "";
		});
	} else if (type === "session.tool.success" || type === "session.tool.failed") {
		setAgent((s) => {
			s.doing = "";
		});
	} else if (type === "session.tool.called") {
		// Close any pre-tool streaming bubble so post-tool text renders chronologically below the tool note.
		finishStreaming(eventSid);
		// What the editor's own tools did is said by what did it (`editorStep`).
		if (isEditorTool(toolNames.get(d?.id))) return;
		addEntry({ role: "note", text: `tool: ${d?.input?.code ? "execute (code)" : (JSON.stringify(d?.input) ?? "").slice(0, 120)}`, meta: "step:tool", sessionID: d?.sessionID });
	} else if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type)) {
		finishStreaming(eventSid);
		setAgent((s) => {
			s.pendingPermissions = s.pendingPermissions.filter((p) => p.sessionID !== eventSid);
			s.pendingForms = s.pendingForms.filter((f) => f.sessionID !== eventSid);
		});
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

/**
 * How much may go with a question to the model in use (ADR 0073). A model that may cost money keeps the small budget:
 * what it is sent is what is paid for. Nothing is known of a model's size until opencode has given its list, so what
 * prepares a prompt starts opencode first.
 */
export const budgetNow = (): ContextBudget => {
	const wanted = parseModelRef(currentModelNow())?.normalized;
	const list = effectiveAgentModels(snapshot(agent).models, snapshot(state).settings.agentOwnModels);
	const model = list.find((m) => parseModelRef(`${m.providerID}/${m.id}`)?.normalized === wanted);
	return model?.local ? contextBudget(model.context) : SMALL_BUDGET;
};

/** What `budgetNow` depends on, read so that a memo follows it: the list opencode gives once it runs, and the model picked. */
export const budgetFollowed = (): string => `${agent.models.length}|${currentModel()}|${(state.settings.agentOwnModels ?? []).join(",")}`;

/**
 * The reasoning level for a turn whose answer is checked and sent back with what is wrong (a build, a test script, a
 * tidy step), where the user has not chosen one: none, on a model that offers it. A model's own default can be its
 * highest. On a 35B model on a workstation (measured 2026-12-24) three of four units were still being thought about
 * after 170 seconds at the low level, and without thinking the same units were written and checked in 7 to 35.
 */
export const checkedTurnLevel = (): string | undefined => {
	const settings = snapshot(state).settings;
	if (settings.agentReasoningVariant?.trim()) return undefined;
	const wanted = parseModelRef(currentModelNow())?.normalized;
	const model = snapshot(agent).models.find((m) => parseModelRef(`${m.providerID}/${m.id}`)?.normalized === wanted);
	return model?.variants?.find((v) => v === "off" || v === "none");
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

/** Saves the user's preferred reasoning variant (e.g. "off", "low", "high") and resets the active session so the next turn uses it. */
export async function chooseReasoningVariant(variant: string): Promise<boolean> {
	const clean = variant.trim();
	const saved = await saveSetting({ agentReasoningVariant: clean || null }, "user");
	if (!saved) return false;
	setAgent((s) => {
		dropChatSession(s);
	});
	return true;
}

/** Sends a user decision for an interactive opencode `permission.asked` prompt (`shell` never allows `"always"`). */
export async function replyPermission(
	sessionID: string,
	requestID: string,
	decision: "once" | "always" | "reject",
	message?: string,
): Promise<boolean> {
	const existing = snapshot(agent).pendingPermissions.find((p) => p.id === requestID && p.sessionID === sessionID);
	const safeDecision = existing && !existing.allowAlways && decision === "always" ? "once" : decision;
	try {
		await backend.agent("replyPermission", [{ sessionID, requestID, decision: safeDecision, ...(message ? { message } : {}) }]);
		setAgent((s) => {
			s.pendingPermissions = s.pendingPermissions.filter((p) => !(p.id === requestID && p.sessionID === sessionID));
		});
		return true;
	} catch (e) {
		const msg = errorText(e);
		if (/unknown agent permission request|not running/i.test(msg)) {
			setAgent((s) => {
				s.pendingPermissions = s.pendingPermissions.filter((p) => !(p.id === requestID && p.sessionID === sessionID));
			});
		}
		notify(`Could not reply to permission prompt: ${msg}`, "error");
		return false;
	}
}

/** Submits a user answer to an interactive opencode `form.created` prompt. */
export async function replyForm(
	sessionID: string,
	formID: string,
	answer: Record<string, unknown>,
): Promise<boolean> {
	try {
		await backend.agent("replyForm", [{ sessionID, formID, answer }]);
		setAgent((s) => {
			s.pendingForms = s.pendingForms.filter((f) => !(f.id === formID && f.sessionID === sessionID));
		});
		return true;
	} catch (e) {
		const msg = errorText(e);
		if (/invalid agent form reply|unknown|not running/i.test(msg)) {
			setAgent((s) => {
				s.pendingForms = s.pendingForms.filter((f) => !(f.id === formID && f.sessionID === sessionID));
			});
		}
		notify(`Could not submit agent form: ${msg}`, "error");
		return false;
	}
}

/** Cancels an interactive opencode `form.created` prompt. */
export async function cancelForm(sessionID: string, formID: string): Promise<boolean> {
	try {
		await backend.agent("cancelForm", [{ sessionID, formID }]);
		setAgent((s) => {
			s.pendingForms = s.pendingForms.filter((f) => !(f.id === formID && f.sessionID === sessionID));
		});
		return true;
	} catch (e) {
		setAgent((s) => {
			s.pendingForms = s.pendingForms.filter((f) => !(f.id === formID && f.sessionID === sessionID));
		});
		notify(`Could not cancel agent form: ${errorText(e)}`, "error");
		return false;
	}
}

/** One prompt; streams into the conversation (unless `channel: "automation"`); returns the reply. */
export async function ask(
	text: string,
	options: {
		title?: string;
		skills?: string[];
		agent?: string;
		command?: { name: string; args?: string };
		variant?: string;
		permissionProfile?: AgentPermissionProfile;
		show?: string;
		keep?: boolean;
		sessionID?: string;
		toolLimit?: number;
		editorTools?: boolean;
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
		// If the user sends while a lazy-loaded SQLite thread hasn't arrived yet, after a sibling tab superseded it,
		// or while a peer clear hasn't confirmed whether the active thread survived, start a fresh thread so local
		// turns never clobber or resurrect another tab's SQLite state (C3-P2-01, C3-P4-02, C3-P4-03).
		const curSnap = snapshot(agent);
		const curActiveId = curSnap.activeThreadId;
		if (
			isActiveThreadUnloaded(curSnap) ||
			(curActiveId &&
				(curActiveId === peerStaleActiveThreadId ||
					isThreadPendingDelete(sync, curActiveId) ||
					(sync.peerClearPending && !sync.locallyMutatedThreads.has(curActiveId))))
		) {
			loadingThreadId = null;
			peerStaleActiveThreadId = null;
			peerSyncedCleanThreadId = null;
			setAgent((s) => {
				s.activeThreadId = null;
			});
		} else {
			peerSyncedCleanThreadId = null;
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
	clearTimeout(reachedAfter);
	setAgent((s) => {
		s.busy = true;
		s.elsewhere = channel === "automation";
		s.askedAt = Date.now();
		s.doing = "";
		s.trouble = "";
	});
	toolNames.clear();
	left.clear();
	activeTurn = turnState;
	turns.begin(options.sessionID);
	if (channel === "chat") {
		addEntry({ role: "user", text: options.show ?? text, ...(options.turn ? { turn: options.turn } : {}) });
	}
	let well = false;
	try {
		if (snapshot(agent).status.state !== "ready") await start();
		if (!stillCurrent()) return null;
		const statusNow = snapshot(agent).status;
		if (statusNow.state !== "ready") {
			const msg = statusNow.message || "opencode is not ready.";
			if (channel === "chat") addEntry({ role: "note", meta: TURN_ENDED, text: turnNote("failed", { error: msg }) });
			log(`agent turn failed: ${msg}`, "agent", "error");
			return null;
		}
		let reply = (await backend.agent("ask", [
			{
				text,
				title: options.title,
				skills: options.skills,
				keep: options.keep,
				sessionID: options.sessionID,
				toolLimit: options.toolLimit,
				...(options.agent ? { agent: options.agent } : {}),
				...(options.command ? { command: options.command } : {}),
				...(options.variant ? { variant: options.variant } : {}),
				...(options.permissionProfile ? { permissionProfile: options.permissionProfile } : {}),
				...(channel === "automation" ? { automation: true } : options.editorTools ? { editorTools: true } : {}),
			},
		])) as AgentReply;
		if (!stillCurrent()) return null;
		// The app ended it, and not the person.
		let because = reply.outcome === "interrupted" && turns.stopping ? turnState.ended : undefined;
		const circled = Boolean(because);
		if (because && channel === "chat" && options.keep) {
			const said = await closingWords(reply.sessionID, turnState);
			if (!stillCurrent()) return null;
			if (turns.stopping) because = undefined;
			if (said) {
				because = undefined;
				const [was, now] = [reply.tokens, said.tokens];
				reply = { ...said, cost: (reply.cost ?? 0) + (said.cost ?? 0), ...(was && now ? { tokens: { input: was.input + now.input, output: was.output + now.output, cached: (was.cached ?? 0) + (now.cached ?? 0) } } : {}) };
			}
		}

		const outcome = because ? { because } : reply.outcome === "interrupted" && turns.stopping ? "stopped by you" : reply.outcome;
		const stopped = outcome !== reply.outcome;
		well = outcome === "succeeded";
		if (well && !jobs) cutOff = null;
		if (channel === "chat") {
			if (turnState.streamedEntryId === null && typeof reply.text === "string" && (reply.text.length > 0 || Boolean(reply.reasoning))) {
				addEntry({
					role: "agent",
					text: reply.text,
					...(reply.reasoning ? { reasoning: reply.reasoning } : {}),
					sessionID: reply.sessionID,
					...(options.turn ? { turn: options.turn } : {}),
				});
			} else if (turnState.streamedEntryId !== null) {
				const streamedId = turnState.streamedEntryId;
				setAgent((s) => {
					const hit = s.entries.find((e) => e.id === streamedId);
					if (!hit) return;
					if (reply.reasoning && !hit.reasoning) hit.reasoning = reply.reasoning;
					if (reply.text && !hit.text) hit.text = reply.text;
				});
			}
			// An answer is its own sign that all went well. What it took is in Output, and here when it cost something.
			if (outcome !== "succeeded" || reply.cost || reply.error) addEntry({ role: "note", ...(outcome !== "succeeded" ? { meta: TURN_ENDED } : {}), text: turnNote(outcome, { ...reply, error: reply.error && whyFailed(reply.error) }) });
			else log([circled ? "agent turn ended by the app, which asked it for its closing words" : "agent turn done", turnNote(outcome, reply)].filter(Boolean).join(": "), "agent", "info");
			// A local model's context drops what does not fit without a word: the reply then answers a question it only half saw.
			const cut = cutNote(looksCut(text.length, (reply.tokens?.input ?? 0) + (reply.tokens?.cached ?? 0)), Boolean(options.sessionID));
			if (cut) addEntry({ role: "note", text: cut });
			// Said by the app, and below the answer: a small model that was told so still wrote that it had made the change.
			if (left.size && !stopped) addEntry({ role: "note", text: `Not changed, as you were typing in ${left.size === 1 ? "it" : "them"}: ${[...left].join(", ")}. Ask for it again when you are done there.` });
		} else {
			log(
				`${options.show ?? options.title ?? "Automated agent turn"}: ${[outcome === "succeeded" ? "done" : "", turnNote(outcome, reply)].filter(Boolean).join(" · ").replaceAll("\n", " · ")}`,
				"agent",
				reply.outcome !== "succeeded" && !stopped ? "error" : "info",
			);
		}
		// A turn that did not finish is kept in Output too: the conversation can be cleared, and the reason is what gets fixed.
		if (channel === "chat" && reply.outcome !== "succeeded" && !stopped) log(`agent turn ${reply.outcome}${reply.error ? `: ${reply.error}` : ""}`);
		return reply;
	} catch (e) {
		const msg = errorText(e);
		if (stillCurrent() && channel === "chat") addEntry({ role: "note", meta: TURN_ENDED, text: turnNote("failed", { error: msg }) });
		// If a kept session was rejected because its model was revoked/unconfirmed or closed, clear chatSession so chat is not wedged (C3-05).
		if (
			stillCurrent() &&
			options.sessionID &&
			/not a local model and has not been confirmed|Invalid agent model|Session was closed/i.test(msg)
		) {
			setAgent((s) => {
				if (s.chatSession === options.sessionID) dropChatSession(s, false);
			});
		}
		log(`agent request failed: ${msg}`, "agent", "error");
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
				s.trouble = "";
				s.pendingPermissions = [];
				s.pendingForms = [];
			});
		}
		if (stillCurrent() && channel === "chat") persistCurrentThread();
		// Once what asked has seen to its answer.
		if (isOwnTurn && jobs) jobWell = well;
		else if (isOwnTurn) setTimeout(() => turnEnds.forEach((told) => told(well)));
	}
}

/** Told when a turn has ended, or the last one of a job, with whether it ended as it should: not stopped, and not failed. */
export const turnEnds = new Set<(well: boolean) => void>();

let jobs = 0;
let jobWell = true;
/** Whether work of several turns is under way. A question asked between two of them took the build's next turn from it. */
export const jobIsOut = () => jobs > 0;
/** Does work that asks the agent several times as one job: what waits for the agent waits for the end of it. */
export async function inOneJob<T>(work: () => Promise<T>): Promise<T> {
	if (!jobs++) jobWell = true;
	setAgent((s) => void (s.job = true));
	try {
		return await work();
	} catch (e) {
		jobWell = false;
		throw e;
	} finally {
		if (!--jobs) {
			setAgent((s) => void (s.job = false));
			if (jobWell) cutOff = null;
			setTimeout(() => !jobs && !activeTurn && turnEnds.forEach((told) => told(jobWell)));
		}
	}
}

/**
 * Asks a turn that the app ended for its closing words, in the same conversation and with no tool that answers. It had
 * mostly done what was asked, and the user was left with "Stopped" and no word of what was made (ADR 0088). Null when it
 * says nothing: then the note says why it was stopped.
 */
async function closingWords(sessionID: string, turn: ActiveTurn): Promise<AgentReply | null> {
	// The stop that ended it is over: from here on a stop is the person's own.
	turns.end();
	turns.begin(sessionID);
	turn.ended = undefined;
	turn.streamedEntryId = null;
	setAgent((s) => {
		s.stopping = false;
		s.doing = "";
	});
	const said = (await backend.agent("ask", [{ text: CLOSING_WORDS, keep: true, sessionID, toolLimit: 2 }]).catch(() => null)) as AgentReply | null;
	return said?.outcome === "succeeded" && said.text.trim() ? said : null;
}

/** Ends the turn for a reason of the app's own, which the conversation gives where it would say "stopped by you". */
export function endTurn(why: string) {
	if (!activeTurn || turns.stopping) return;
	activeTurn.ended = why;
	void stopTurn().catch(() => {});
}

/**
 * Stops the reply in flight, from the moment it was asked for: before opencode
 * has a session for it, the stop is remembered and sent as soon as it has one.
 */
export function interrupt(): Promise<void> {
	// Pressed while the app was ending the turn already: it is the person's stop, and nothing more is asked of the agent.
	if (activeTurn) activeTurn.ended = undefined;
	return stopTurn();
}

async function stopTurn(): Promise<void> {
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
