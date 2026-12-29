// The browser host: serves the built UI and carries the backend over a
// WebSocket, on 127.0.0.1 only. For development and UI checks; the app
// uses Electrobun's RPC (index.ts).
//
//   hutch run web [folder]      then open http://127.0.0.1:5190
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { ServerWebSocket } from "bun";
import { IN_SETTINGS, type BackendEvents, type Call, type KeptText, type LspState, type Push, type Reply } from "../shared/protocol";
import { redactSecrets } from "../shared/redact";
import { createBackend, dispatch } from "./backend";
import { fileKey } from "./workspace";

const MAX_WS_PAYLOAD = 32 * 1024 * 1024;
export const HTML_CSP =
	"default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";

function withSep(p: string): string {
	return p.endsWith(sep) ? p : p + sep;
}

/** Strict Host header allowlist: loopback only on the active port (mitigates DNS rebinding). */
export function isAllowedHost(host: string | null | undefined, port: number): boolean {
	if (!host) return false;
	const normalized = host.toLowerCase();
	return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`;
}

/** Strict Origin header check for WebSocket upgrades (mitigates CSWSH). */
export function isAllowedOrigin(origin: string | null | undefined, host: string | null | undefined): boolean {
	if (!origin || !host) return false;
	const h = host.toLowerCase();
	if (/[\s/@?#]/.test(h)) return false;
	const o = origin.toLowerCase();
	return o === `http://${h}` || o === `https://${h}`;
}

/** Constant-time token comparison over equal-length UTF-8 byte buffers. */
export function tokensMatch(given: string | null | undefined, expected: string): boolean {
	if (!given || !expected) return false;
	const a = Buffer.from(given, "utf8");
	const b = Buffer.from(expected, "utf8");
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

export type StaticPathResult =
	| { ok: true; path: string; isIndex: boolean }
	| { ok: false; status: 400 | 403 | 404 };

/** Resolves a URL pathname safely inside `distDir`, rejecting malformed URIs, prefix collisions, and symlink escapes. */
export function resolveStaticPath(distDir: string, pathname: string): StaticPathResult {
	let decoded: string;
	try {
		decoded = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
	} catch {
		return { ok: false, status: 400 };
	}
	if (decoded.includes("\0")) return { ok: false, status: 400 };

	const dist = resolve(distDir);
	const safeDecoded = decoded.replace(/\\/g, "/");
	const rel = safeDecoded.startsWith("/") ? "." + safeDecoded : safeDecoded;
	const target = resolve(dist, rel);
	const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
	if (!fold(target).startsWith(withSep(fold(dist)))) {
		return { ok: false, status: 403 };
	}

	let realDist: string;
	try {
		realDist = realpathSync(dist);
	} catch {
		return { ok: false, status: 404 };
	}

	let realTarget: string;
	try {
		realTarget = realpathSync(target);
	} catch (e: any) {
		if (e?.code === "ENOENT" || e?.code === "ENOTDIR") {
			try {
				if (lstatSync(target).isSymbolicLink()) return { ok: false, status: 403 };
			} catch {
				// Not a symlink; genuinely missing.
			}
			return { ok: false, status: 404 };
		}
		return { ok: false, status: 403 };
	}

	const realCmp = (p: string) => (process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p);
	if (!realCmp(realTarget).startsWith(withSep(realCmp(realDist)))) {
		return { ok: false, status: 403 };
	}

	try {
		if (!statSync(realTarget).isFile()) return { ok: false, status: 404 };
	} catch {
		return { ok: false, status: 404 };
	}

	const isIndex = realCmp(realTarget) === realCmp(join(realDist, "index.html"));
	return { ok: true, path: realTarget, isIndex };
}

/** Injects the per-launch WebSocket authentication token meta tag into the `<head>` of index.html. */
export function injectTokenMeta(html: string, token: string): string {
	const meta = `<meta name="ssl-studio-token" content="${token}">`;
	if (/<head(\s[^>]*)?>/i.test(html)) {
		return html.replace(/<head(\s[^>]*)?>/i, (match) => `${match}\n\t\t${meta}`);
	}
	if (/<\/head>/i.test(html)) {
		return html.replace(/<\/head>/i, `${meta}</head>`);
	}
	return `${meta}\n${html}`;
}

/** What an outbox needs of a socket. Bun's `send` says how it went: the bytes sent, -1 for taken but held back, 0 for dropped. */
export type OutboxSocket = { readyState: number; send(text: string): number; getBufferedAmount(): number; close(code?: number, reason?: string): void };

/** With more than this held back in the socket, what comes next waits here: the socket drops what it is given past its own limit (16 MB). */
const SOCKET_LOW_WATER = 1024 * 1024;
/** As much as may wait for one tab, in characters. A tab that far behind is not reading, and is let go of. */
const MAX_WAITING_CHARS = 256 * 1024 * 1024;
/** How often what waits is looked at again, should the socket never say that it drained. */
const OUTBOX_RETRY_MS = 250;

/**
 * What one tab is sent, in order and none of it lost. A socket with a large reply still on its way (a picture)
 * drops what it is given next, and says so only in what `send` returns. Nobody read that: the reply was gone, and
 * the call it answered waited for ever. Here what the socket has no room for waits, and goes when the socket has
 * drained. A tab that cannot be sent to at all is closed: the view fails every call in flight when its
 * connection closes, which is an answer, where silence is none.
 *
 * What waits is never sent from inside the socket's own `drain` call. Bun's socket, given a large message
 * there, holds it and sends no more of it until something else stirs the connection: the tab's next call, or the
 * keep-alive ping more than a minute and a half later. A tab that had asked for three pictures and then only
 * waited (a Markdown preview does) got the first and nothing after it. So `drained()` sends on a later turn of
 * the event loop (`setImmediate`; a microtask still runs inside the call and stalls the same way).
 */
export function createOutbox(ws: OutboxSocket, limit = MAX_WAITING_CHARS, retryMs = OUTBOX_RETRY_MS) {
	const queue: string[] = [];
	let waiting = 0;
	let open = true;
	/** A send of what waits is due on a later turn. */
	let due = false;
	let retry: ReturnType<typeof setTimeout> | undefined;
	const rest = () => {
		queue.length = 0;
		waiting = 0;
		if (retry !== undefined) clearTimeout(retry);
		retry = undefined;
	};
	const giveUp = () => {
		open = false;
		rest();
		try {
			ws.close(1013, "SSL Studio could not send this tab its replies.");
		} catch {
			// Already closed.
		}
	};
	const room = () => ws.getBufferedAmount() <= SOCKET_LOW_WATER;
	/** True when the socket took the text: sent, or held back by the socket itself, which sends it on. */
	const give = (text: string): boolean => {
		try {
			return ws.send(text) !== 0;
		} catch {
			giveUp();
			return false;
		}
	};
	/** While anything waits it is looked at again after a while, drain or no drain: a reply must not hang on one event. */
	const watch = () => {
		if (retry !== undefined || !open || queue.length === 0) return;
		retry = setTimeout(() => {
			retry = undefined;
			flush();
		}, retryMs);
		(retry as { unref?: () => void }).unref?.();
	};
	/** What waits goes, oldest first, while there is room. Never called from inside the socket's `drain`. */
	const flush = () => {
		due = false;
		while (open && queue.length && room() && give(queue[0]!)) waiting -= queue.shift()!.length;
		watch();
	};
	return {
		send(text: string) {
			if (!open || ws.readyState !== 1) return;
			if (queue.length === 0 && room() && give(text)) return;
			if (!open) return;
			queue.push(text);
			waiting += text.length;
			if (waiting > limit) return giveUp();
			watch();
		},
		/** The socket has sent some of what it held back: what waited here goes on the next turn of the event loop. */
		drained() {
			if (due || !open || queue.length === 0) return;
			due = true;
			setImmediate(flush);
		},
		/** The socket closed: there is no one to send to. */
		closed() {
			open = false;
			rest();
		},
		/** How many messages wait for the socket to drain. */
		get waiting() {
			return queue.length;
		},
	};
}

function jsonObject(text: string): Record<string, unknown> | null {
	try {
		const value = JSON.parse(text);
		return value && typeof value === "object" && !Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}

/**
 * How the tabs of one host share its one language server. Each tab numbers its requests from 1, and every tab
 * was sent every answer: a tab took another's answer for its own request of the same number. Here a request
 * goes to the server under a number of the host's own, and its answer goes back, under the tab's number, to the
 * tab that asked and to no other. What the server says unasked (diagnostics, logs) concerns the workspace and
 * goes to every tab. What the server asks (its configuration) goes to every tab too, and the first answer is the
 * answer: the rest are not sent on. A shared LSP process only accepts one `initialize`/`initialized` handshake, so
 * the first tab's `initialize` response is cached and replayed to additional tabs (or coalesced while in flight)
 * while duplicate `initialized` notifications are suppressed until `reset()`.
 */
export function createLspRoutes<Tab>() {
	let next = 1;
	/** Requests of the tabs that the server has yet to answer, by the number the server was given. */
	const asked = new Map<number, { tab: Tab; id: unknown }>();
	/** Requests of the server that no tab has answered yet. */
	const serverAsked = new Set<string>();
	/** Cached `initialize` response envelope (replayed with each joining tab's request id). */
	let initCached: Record<string, unknown> | null = null;
	/** Server-assigned id of the in-flight `initialize` request, if any. */
	let initInFlightId: number | null = null;
	/** Additional tabs that sent `initialize` while the first tab's handshake was still in flight. */
	const initWaiters: { tab: Tab; id: unknown }[] = [];
	/** Whether an `initialized` notification has already been forwarded to the current server. */
	let initializedSent = false;
	const has = (id: unknown) => id !== undefined && id !== null;
	return {
		/** A tab's message as the server is to be given it, or null for one that is not sent on. */
		fromTab(tab: Tab, text: string, replay?: (msg: { tab: Tab; text: string }) => void): string | null {
			const message = jsonObject(text);
			if (!message) return text;
			if (!has(message.id)) {
				if (message.method === "initialized") {
					// One that comes before this server has answered is for the server before it, and would be taken for this one's.
					if (initializedSent || initCached === null) return null;
					initializedSent = true;
				}
				return text;
			}
			if (typeof message.method === "string") {
				if (message.method === "initialize") {
					if (initCached !== null) {
						replay?.({ tab, text: JSON.stringify({ ...initCached, id: message.id }) });
						return null;
					}
					if (initInFlightId !== null) {
						initWaiters.push({ tab, id: message.id });
						return null;
					}
					const id = next++;
					initInFlightId = id;
					asked.set(id, { tab, id: message.id });
					return JSON.stringify({ ...message, id });
				}
				const id = next++;
				asked.set(id, { tab, id: message.id });
				return JSON.stringify({ ...message, id });
			}
			return serverAsked.delete(JSON.stringify(message.id)) ? text : null;
		},
		/** A server's message as a tab is to be given it: `tab` is the one it is for, absent when it is for all. Extra queued `initialize` waiters are delivered via `extra`. Null when the tab that asked is gone. */
		fromServer(text: string, extra?: (msg: { text: string; tab: Tab }) => void): { text: string; tab?: Tab } | null {
			const message = jsonObject(text);
			if (!message || !has(message.id)) return { text };
			if (typeof message.method === "string") {
				serverAsked.add(JSON.stringify(message.id));
				return { text };
			}
			const serverId = typeof message.id === "number" ? message.id : undefined;
			if (serverId !== undefined && serverId === initInFlightId) {
				initInFlightId = null;
				const waiters = initWaiters.splice(0);
				const primary = asked.get(serverId);
				asked.delete(serverId);
				if ("result" in message && !("error" in message)) {
					initCached = { ...message };
				}
				const deliveries: { text: string; tab: Tab }[] = [];
				if (primary) deliveries.push({ text: JSON.stringify({ ...message, id: primary.id }), tab: primary.tab });
				for (const w of waiters) deliveries.push({ text: JSON.stringify({ ...message, id: w.id }), tab: w.tab });
				if (deliveries.length === 0) return null;
				const [first, ...rest] = deliveries;
				for (const item of rest) extra?.(item);
				return first!;
			}
			const route = serverId !== undefined ? asked.get(serverId) : undefined;
			if (!route) return null;
			asked.delete(serverId!);
			return { text: JSON.stringify({ ...message, id: route.id }), tab: route.tab };
		},
		/** A tab closed: nothing is owed to it. */
		forget(tab: Tab) {
			for (const [id, route] of asked) if (route.tab === tab) asked.delete(id);
			for (let i = initWaiters.length - 1; i >= 0; i--) {
				if (initWaiters[i]!.tab === tab) initWaiters.splice(i, 1);
			}
		},
		/** The server stopped or started anew: it answers nothing asked before, and numbers its own requests from the start. */
		reset() {
			asked.clear();
			serverAsked.clear();
			initCached = null;
			initInFlightId = null;
			initWaiters.length = 0;
			initializedSent = false;
		},
	};
}

/** The agent session an event is about, as the adapter itself reads it (src/bun/agent.ts, `dispatch`); undefined for one about no session (its status). */
export function agentEventSession(payload: BackendEvents["agent"]): string | undefined {
	const data = payload?.data as { sessionID?: unknown; form?: { sessionID?: unknown } } | null | undefined;
	const sessionID = data?.sessionID ?? data?.form?.sessionID;
	return typeof sessionID === "string" && sessionID ? sessionID : undefined;
}

/** As many agent sessions as the host remembers the tab of. */
const MAX_SESSION_OWNERS = 500;

export function startWebHost(options?: { port?: number; dist?: string; folder?: string | string[]; token?: string; quit?: () => void }) {
	const port = options?.port ?? Number(process.env.PORT ?? 5190);
	const dist = resolve(options?.dist ?? join(import.meta.dir, "../../dist"));
	const folder = options?.folder;
	const token = options?.token ?? randomUUID();
	const sockets = new Map<ServerWebSocket<unknown>, ReturnType<typeof createOutbox>>();
	const post = (ws: ServerWebSocket<unknown>, text: string) => sockets.get(ws)?.send(text);
	const lspRoutes = createLspRoutes<ServerWebSocket<unknown>>();
	type CallContext = { ws: ServerWebSocket<unknown>; token: symbol; sessionId: string | null };
	/** The tab and turn token whose call is being answered, wherever in that call's work an event is sent from. */
	const calling = new AsyncLocalStorage<CallContext>();
	/**
	 * The tab each agent session belongs to: the one whose call started it, or last asked on it. A turn's events
	 * went to every tab, and a tab that was itself waiting on a turn took another tab's for its own: it showed
	 * that text, and its Stop stopped that turn too.
	 */
	const sessionOwner = new Map<string, ServerWebSocket<unknown>>();
	/** Active in-flight agent turns keyed by sessionID -> per-call token so a stale finally never clears another tab's lock. */
	const activeAgentSessions = new Map<string, symbol>();
	/** Sessions whose owning tab closed before the turn finished: drop late events instead of broadcasting them to other tabs. */
	const orphanedSessions = new Set<string>();
	const orphan = (sessionID: string) => {
		sessionOwner.delete(sessionID);
		orphanedSessions.delete(sessionID);
		orphanedSessions.add(sessionID);
		if (orphanedSessions.size > MAX_SESSION_OWNERS) orphanedSessions.delete(orphanedSessions.values().next().value!);
	};
	const own = (sessionID: string, ws: ServerWebSocket<unknown>) => {
		orphanedSessions.delete(sessionID);
		sessionOwner.delete(sessionID);
		sessionOwner.set(sessionID, ws);
		if (sessionOwner.size > MAX_SESSION_OWNERS) sessionOwner.delete(sessionOwner.keys().next().value!);
	};
	const forgetOwner = (ws: ServerWebSocket<unknown>) => {
		for (const [sid, owner] of sessionOwner) {
			if (owner === ws) orphan(sid);
		}
	};
	/** Per-tab terminal ownership (Q3, C2-D2): scopes list/write/resize/kill/events to the creator tab and reaps on tab close. */
	const terminalOwner = new Map<string, ServerWebSocket<unknown>>();
	/** Recently exited terminal IDs so a fast exit before `terminalCreate` resolves never re-inserts a dead owner entry (C2-D2). */
	const exitedTerminals = new Set<string>();
	const reapTabTerminals = (ws: ServerWebSocket<unknown>) => {
		for (const [tid, owner] of terminalOwner) {
			if (owner === ws) {
				terminalOwner.delete(tid);
				void backend.api.terminalKill(tid).catch(() => {});
			}
		}
	};
	/** An event as the tabs are sent it: to the one tab it belongs to, or, shared by all (the workspace, the servers' states), to every tab. */
	const push = (event: keyof BackendEvents, payload: unknown, only?: ServerWebSocket<unknown>) => {
		const text = JSON.stringify({ event, payload } satisfies Push);
		if (only) return void post(only, text);
		for (const outbox of sockets.values()) outbox.send(text);
	};
	/**
	 * Which tabs of the browser have unsaved text of a document, by its path. The app keeps one text for each document, and
	 * a tab that was copied by hand has the same ones: whoever typed last had theirs kept, and the other's was gone after a
	 * restart without a word (ADR 0132).
	 */
	const unsavedIn = new Map<string, { tabs: Set<ServerWebSocket<unknown>>; said: boolean }>();
	const hasUnsaved = (tab: ServerWebSocket<unknown>, path: string) => {
		const of = unsavedIn.get(path) ?? { tabs: new Set(), said: false };
		unsavedIn.set(path, of);
		of.tabs.add(tab);
		return of;
	};
	/** Says whether another tab still has some. */
	const hasNoUnsaved = (tab: ServerWebSocket<unknown>, path: string): boolean => {
		const of = unsavedIn.get(path);
		of?.tabs.delete(tab);
		if (of?.tabs.size) return true;
		unsavedIn.delete(path);
		return false;
	};
	/** What a tab asks to have kept and forgotten, as it goes to the app: what another tab still has unsaved is not forgotten. */
	const keepOf = (tab: ServerWebSocket<unknown>, [root, keep, drop]: unknown[]): unknown[] => {
		for (const { path } of Array.isArray(keep) ? (keep as KeptText[]) : []) {
			const of = hasUnsaved(tab, path);
			if (of.tabs.size < 2 || of.said) continue;
			of.said = true;
			const text = `${path.split(/[\\/:]/).at(-1)} has unsaved text in two tabs of the browser. Only one text is kept for it, the one typed in last: save it in one of them.`;
			for (const each of of.tabs) push("notice", { kind: "error", text }, each);
		}
		return [root, keep, Array.isArray(drop) ? drop.filter((path) => !hasNoUnsaved(tab, path)) : drop];
	};
	let stopFn: (() => void) | undefined;

	const backend = createBackend(
		{
			app: "0.1.0 (browser host)",
			kind: "browser",
			isWebHost: true,
			restrictPaths: true,
			quit:
				options?.quit ??
				(() => {
					stopFn?.();
					process.exit(0);
				}),
			emit: (event, payload) => {
				if (event === "lsp") {
					const extras: { text: string; tab: ServerWebSocket<unknown> }[] = [];
					const routed = lspRoutes.fromServer(payload as string, (item) => extras.push(item));
					if (routed) push(event, routed.text, routed.tab);
					for (const item of extras) push(event, item.text, item.tab);
					return;
				}
				if (event === "lspState" && (payload as LspState).state !== "running") lspRoutes.reset();
				if (event === "agent") {
					const agentEvent = payload as BackendEvents["agent"];
					const sessionID = agentEventSession(agentEvent);
					// A session is announced from inside the call that asked for it, so the tab of that call is its tab.
					const ctx = agentEvent.type === "session" ? calling.getStore() : undefined;
					if (sessionID && ctx) {
						ctx.sessionId = sessionID;
						if (sockets.has(ctx.ws)) {
							own(sessionID, ctx.ws);
							activeAgentSessions.set(sessionID, ctx.token);
						} else {
							orphan(sessionID);
						}
					}
					// opencode stopped: its sessions went with it.
					if (agentEvent.type === "status" && /^(off|failed)$/.test(String((agentEvent.data as { state?: unknown } | null)?.state))) {
						sessionOwner.clear();
						activeAgentSessions.clear();
						orphanedSessions.clear();
					}
					if (sessionID && orphanedSessions.has(sessionID)) return;
					// A session nobody is known to have asked for is told to every tab, as all events were before.
					return push(event, payload, sessionID ? sessionOwner.get(sessionID) : undefined);
				}
				if (event === "workspaceChanged" && (payload as { reason?: unknown } | null)?.reason === "reset") {
					terminalOwner.clear();
					exitedTerminals.clear();
				}
				if (event === "terminalData" || event === "terminalExit") {
					const tid = typeof (payload as { id?: unknown } | null)?.id === "string" ? (payload as { id: string }).id : "";
					if (!tid) return;
					let owner = terminalOwner.get(tid);
					if (!owner) {
						const ctx = calling.getStore();
						if (ctx && sockets.has(ctx.ws)) {
							terminalOwner.set(tid, ctx.ws);
							owner = ctx.ws;
						}
					}
					if (event === "terminalExit") {
						terminalOwner.delete(tid);
						exitedTerminals.add(tid);
						if (exitedTerminals.size > 256) exitedTerminals.delete(exitedTerminals.values().next().value!);
					}
					if (owner && sockets.has(owner)) push(event, payload, owner);
					return;
				}
				if (event === "settingsChanged" || event === "customizationsChanged") {
					const origin = calling.getStore()?.ws;
					const text = JSON.stringify({ event, payload } satisfies Push);
					for (const [sock, outbox] of sockets) {
						if (sock !== origin) outbox.send(text);
					}
					return;
				}
				push(event, payload);
			},
			// RPC-originated file mutations reach the other tabs only. Only the backend's explicit peer channel skips
			// the calling tab: watcher callbacks inherit the async context of the RPC that created the watcher
			// (openFolder / addWorkspaceFolder), so inferring the sender inside `emit` silenced that tab (C3-3b).
			emitPeer: (event, payload) => {
				const origin = calling.getStore()?.ws;
				const text = JSON.stringify({ event, payload } satisfies Push);
				for (const [sock, outbox] of sockets) {
					if (sock !== origin) outbox.send(text);
				}
			},
			// No native dialogs in a browser tab: the UI asks for a path instead.
			pick: async () => null,
			trash: async () => {
				throw new Error("delete is only available in the app");
			},
		},
		folder,
	);

	const server = Bun.serve({
		hostname: "127.0.0.1",
		port,
		async fetch(req, srv) {
			const activePort = srv.port ?? port;
			const host = req.headers.get("host");
			if (!isAllowedHost(host, activePort)) {
				return new Response("forbidden", { status: 403 });
			}
			let url: URL;
			try {
				url = new URL(req.url);
			} catch {
				return new Response("bad request", { status: 400 });
			}
			if (url.pathname === "/backend") {
				if (!isAllowedOrigin(req.headers.get("origin"), host) || !tokensMatch(url.searchParams.get("token"), token)) {
					return new Response("forbidden", { status: 403 });
				}
				return srv.upgrade(req, { data: undefined }) ? undefined : new Response("upgrade failed", { status: 400 });
			}
			if (url.pathname === "/favicon.ico") {
				return new Response(null, { status: 204 });
			}
			const resolved = resolveStaticPath(dist, url.pathname);
			if (!resolved.ok) {
				const body = resolved.status === 400 ? "bad request" : resolved.status === 403 ? "forbidden" : "not found";
				return new Response(body, { status: resolved.status });
			}
			if (resolved.isIndex) {
				const html = await Bun.file(resolved.path).text();
				return new Response(injectTokenMeta(html, token), {
					headers: {
						"Content-Type": "text/html; charset=utf-8",
						"Cache-Control": "no-store",
						"Content-Security-Policy": HTML_CSP,
					},
				});
			}
			if (/\.html?$/i.test(resolved.path)) {
				return new Response(Bun.file(resolved.path), {
					headers: {
						"Content-Type": "text/html; charset=utf-8",
						"Content-Security-Policy": HTML_CSP,
					},
				});
			}
			return new Response(Bun.file(resolved.path));
		},
		websocket: {
			maxPayloadLength: MAX_WS_PAYLOAD,
			open: (ws) => void sockets.set(ws, createOutbox(ws)),
			// The outbox sends on a later turn, never from in here: see createOutbox.
			drain: (ws) => sockets.get(ws)?.drained(),
			close: (ws) => {
				sockets.get(ws)?.closed();
				sockets.delete(ws);
				lspRoutes.forget(ws);
				forgetOwner(ws);
				reapTabTerminals(ws);
				for (const path of [...unsavedIn.keys()]) hasNoUnsaved(ws, path);
				// Give a reloading browser tab a fresh LSP process and stop any orphaned debug/terminal subprocesses.
				if (sockets.size === 0) {
					terminalOwner.clear();
					// Drop cached initialize immediately so a fast refresh never receives stale handshake from a dying LSP (C3-10).
					lspRoutes.reset();
					void backend.api
						.terminalList()
						.then((list) => {
							for (const t of list) void backend.api.terminalKill(t.id).catch(() => {});
						})
						.catch(() => {});
					void backend.api.debugStop().catch(() => {});
					void backend.api.lspRestart().catch(() => {});
				}
			},
			async message(ws, message) {
				let raw: unknown;
				try {
					raw = JSON.parse(typeof message === "string" ? message : Buffer.from(message).toString("utf8"));
				} catch {
					return;
				}
				if (
					typeof raw !== "object" ||
					raw === null ||
					typeof (raw as any).id !== "number" ||
					!Number.isFinite((raw as any).id) ||
					typeof (raw as any).method !== "string" ||
					!Array.isArray((raw as any).args)
				) {
					if (typeof raw === "object" && raw !== null && typeof (raw as any).id === "number" && Number.isFinite((raw as any).id)) {
						post(ws, JSON.stringify({ id: (raw as any).id, error: "invalid RPC call" } satisfies Reply));
					}
					return;
				}
				const call = raw as Call;
				let args = call.args;
				let reply: Reply | undefined;
				const lspReplays: { tab: ServerWebSocket<unknown>; text: string }[] = [];
				if (call.method === "lspSend" && typeof args[0] === "string") {
					const text = lspRoutes.fromTab(ws, args[0], (r) => lspReplays.push(r));
					// An answer to the server that another tab has already given, a cached/queued initialize, or duplicate initialized: taken, and not sent on.
					if (text === null) reply = { id: call.id };
					else args = [text, ...args.slice(1)];
				}
				if (call.method === "unsavedKeep") args = keepOf(ws, args);
				const callCtx: CallContext = { ws, token: Symbol("call"), sessionId: null };
				let trackedSession: string | null = null;
				if (call.method === "agent" && args[0] === "ask") {
					// A tab that asks on an idle kept session becomes its owner (including after a reload).
					// Never hijack ownership while another tab's turn is actively in flight on that session.
					const sessionID = (args[1] as { sessionID?: unknown }[] | undefined)?.[0]?.sessionID;
					if (typeof sessionID === "string" && sessionID && !activeAgentSessions.has(sessionID)) {
						own(sessionID, ws);
						activeAgentSessions.set(sessionID, callCtx.token);
						trackedSession = sessionID;
					}
				}
				if (call.method === "agent" && args[0] === "closeSession") {
					const closedSid = (args[1] as unknown[] | undefined)?.[0];
					if (typeof closedSid === "string" && closedSid) {
						sessionOwner.delete(closedSid);
						activeAgentSessions.delete(closedSid);
						orphanedSessions.delete(closedSid);
					}
				}
				const isFullWsSwitch =
					call.method === "openFolder" || call.method === "openWorkspace" || call.method === "closeWorkspace";
				const isPrimaryMutatingCall =
					call.method === "addWorkspaceFolder" ||
					call.method === "removeWorkspaceFolder" ||
					call.method === "setWorkspaceFolderOptions";
				const prevPrimaryRoot = isPrimaryMutatingCall
					? ((await backend.api.workspace().catch(() => null))?.root ?? null)
					: null;
				const preOpenSessions =
					isFullWsSwitch || isPrimaryMutatingCall
						? new Set([...sessionOwner.keys(), ...activeAgentSessions.keys(), ...orphanedSessions])
						: null;
				const preOpenTerminals = isFullWsSwitch ? new Set(terminalOwner.keys()) : null;
				if (call.method === "terminalWrite" || call.method === "terminalResize" || call.method === "terminalKill") {
					const tid = typeof args[0] === "string" ? args[0] : "";
					if (!tid || terminalOwner.get(tid) !== ws) {
						reply = { id: call.id, error: `Terminal is not owned by this tab: ${tid || "(empty)"}` };
					}
				}
				try {
					reply ??= { id: call.id, result: await calling.run(callCtx, () => dispatch(backend.api, call.method, args)) };
					if (call.method === "unsavedKept" && !reply.error) for (const { path } of reply.result as KeptText[]) hasUnsaved(ws, path);
					// Another folder has documents of its own, and an "Untitled-1" there is another. What is typed in Settings stays.
					if (isFullWsSwitch && !reply.error) for (const path of [...unsavedIn.keys()]) if (!path.startsWith(IN_SETTINGS)) unsavedIn.delete(path);
					if (call.method === "terminalList" && !reply.error && Array.isArray(reply.result)) {
						reply = {
							id: call.id,
							result: (reply.result as { id?: unknown }[]).filter((t) => typeof t?.id === "string" && terminalOwner.get(t.id) === ws),
						};
					}
					if (call.method === "terminalCreate" && !reply.error && reply.result && typeof (reply.result as { id?: unknown }).id === "string") {
						const tid = (reply.result as { id: string }).id;
						if (exitedTerminals.delete(tid)) {
							terminalOwner.delete(tid);
						} else if (sockets.has(ws)) {
							terminalOwner.set(tid, ws);
						} else {
							terminalOwner.delete(tid);
							void backend.api.terminalKill(tid).catch(() => {});
						}
					}
					if (call.method === "terminalKill" && !reply.error && typeof args[0] === "string") {
						terminalOwner.delete(args[0]);
					}
					const nextPrimaryRoot =
						isPrimaryMutatingCall && reply.result && typeof (reply.result as { root?: unknown }).root === "string"
							? (reply.result as { root: string }).root
							: null;
					const primarySwitched =
						isPrimaryMutatingCall &&
						Boolean(nextPrimaryRoot) &&
						(!prevPrimaryRoot || fileKey(prevPrimaryRoot) !== fileKey(nextPrimaryRoot!));
					if (preOpenSessions && ((isFullWsSwitch && (reply.result || call.method === "closeWorkspace")) || primarySwitched)) {
						for (const sid of preOpenSessions) {
							sessionOwner.delete(sid);
							activeAgentSessions.delete(sid);
							orphanedSessions.delete(sid);
						}
					}
					if (preOpenTerminals && (reply.result || call.method === "closeWorkspace")) {
						for (const tid of preOpenTerminals) {
							terminalOwner.delete(tid);
						}
					}
				} catch (e: any) {
					reply = { id: call.id, error: redactSecrets(String(e?.message ?? e), [token]) };
				} finally {
					const releaseSession = (sid: string | null) => {
						if (sid && activeAgentSessions.get(sid) === callCtx.token) activeAgentSessions.delete(sid);
					};
					releaseSession(trackedSession);
					releaseSession(callCtx.sessionId);
					if (call.method === "agent" && args[0] === "ask") {
						const resSid = (reply?.result as { sessionID?: unknown } | undefined)?.sessionID;
						if (typeof resSid === "string" && resSid) releaseSession(resSid);
					}
				}
				post(ws, JSON.stringify(reply));
				for (const item of lspReplays) {
					if (sockets.has(item.tab)) push("lsp", item.text, item.tab);
				}
			},
		},
	});

	let stopped = false;
	const stop = () => {
		if (stopped) return;
		stopped = true;
		for (const ws of sockets.keys()) {
			try {
				ws.close();
			} catch {
				// Ignore close errors during shutdown.
			}
		}
		sockets.clear();
		backend.dispose();
		server.stop();
	};
	stopFn = stop;

	return {
		server,
		backend,
		token,
		stop,
		trackedSessionCount: () => sessionOwner.size + activeAgentSessions.size + orphanedSessions.size,
	};
}

if (import.meta.main) {
	const cliArgs = process.argv.slice(2).filter((a) => !a.startsWith("-"));
	const folder = cliArgs.length > 1 ? cliArgs : (cliArgs[0] ?? process.env.SSL_STUDIO_FOLDER);
	const { server, stop } = startWebHost({ folder });
	let shuttingDown = false;
	const shutdown = () => {
		if (shuttingDown) return;
		shuttingDown = true;
		stop();
		process.exit(0);
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
	const label = Array.isArray(folder) ? folder.join(", ") : folder;
	console.log(`SSL Studio (browser host) on http://127.0.0.1:${server.port}/${label ? ` with ${label}` : ""}`);
}
