// Spec-derived deterministic view-layer, ReviewView, StatusBar, gitMarks,
// Git panel, command-flow, and 27-theme WCAG AA contrast assurance tests for
// Source Control & Review (docs/features/source-control-and-review.md).
import { afterAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import type { GitStatus } from "../src/shared/gitStatus";
import type { BackendEvents, Workspace, WorkspaceGitRepo } from "../src/shared/protocol";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { diffCsvTables, shouldCloseComparisonOnEscape } from "../src/view/editor/reviewFlow";
import { folderRowMenuEntries, folderTrailInRepo, pruneRepoDrafts, relPathInRepo } from "../src/view/panels/gitTree";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

// --- Headless browser & Monaco shims (compatible superset of solid2AuditCore / multiRootViewAssurance) ---
const origLocation = (globalThis as any).location;
const origLocalStorage = (globalThis as any).localStorage;
const memStorage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
	(globalThis as any).localStorage = {
		getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
		setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
		removeItem: (k: string) => void memStorage.delete(k),
		clear: () => memStorage.clear(),
	};
}
if (typeof (globalThis as any).window === "undefined") {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		innerWidth: 1280,
		innerHeight: 900,
		addEventListener() {},
		removeEventListener() {},
		location: { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		open: () => null,
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: {} },
		activeElement: null,
		createElement: () => ({ style: {} }),
		querySelector: () => null,
	};
} else if (typeof (globalThis as any).document.querySelector !== "function") {
	(globalThis as any).document.querySelector = () => null;
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}

class MockRange {
	constructor(
		public startLineNumber: number,
		public startColumn: number,
		public endLineNumber: number,
		public endColumn: number,
	) {}
	getStartPosition() {
		return { lineNumber: this.startLineNumber, column: this.startColumn };
	}
	getEndPosition() {
		return { lineNumber: this.endLineNumber, column: this.endColumn };
	}
	static fromPositions(a: { lineNumber: number; column: number }, b: { lineNumber: number; column: number }) {
		return new MockRange(a.lineNumber, a.column, b.lineNumber, b.column);
	}
}

class MockUri {
	readonly scheme: string;
	readonly path: string;
	readonly fsPath: string;
	constructor(scheme: string, path: string) {
		this.scheme = scheme;
		this.path = path;
		this.fsPath = path;
	}
	toString() {
		return this.scheme === "file" ? `file://${encodeURI(this.path)}` : `${this.scheme}:${this.path}`;
	}
	static file(p: string) {
		return new MockUri("file", p.replace(/\\/g, "/"));
	}
	static parse(raw: string) {
		if (raw.startsWith("file://")) return new MockUri("file", decodeURI(raw.slice("file://".length)));
		const idx = raw.indexOf(":");
		return idx >= 0 ? new MockUri(raw.slice(0, idx), raw.slice(idx + 1)) : new MockUri("file", raw);
	}
	static from(parts: { scheme: string; path?: string }) {
		return new MockUri(parts.scheme, parts.path ?? "/");
	}
}

const mockModels = new Map<string, any>();
function createMockModel(text: string, language: string, uri: MockUri) {
	let value = text;
	let version = 1;
	let disposed = false;
	let eol = text.includes("\r\n") ? "\r\n" : "\n";
	const listeners: (() => void)[] = [];
	const model = {
		uri,
		getValue: () => value,
		setValue: (next: string) => {
			value = next;
			version++;
			for (const l of listeners) l();
		},
		getLanguageId: () => language,
		getVersionId: () => version,
		getAlternativeVersionId: () => version,
		getEOL: () => eol,
		setEOL: (seq: number) => {
			eol = seq === 1 ? "\r\n" : "\n";
		},
		getLineCount: () => value.split(/\r?\n/).length,
		getLinesContent: () => value.split(/\r?\n/),
		getLineContent: (line: number) => value.split(/\r?\n/)[line - 1] ?? "",
		getLineMaxColumn: (line: number) => (value.split(/\r?\n/)[line - 1]?.length ?? 0) + 1,
		getFullModelRange: () => new MockRange(1, 1, value.split(/\r?\n/).length, 1000),
		getPositionAt: (offset: number) => {
			const before = value.slice(0, offset).split("\n");
			return { lineNumber: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
		},
		pushStackElement: () => {},
		pushEditOperations: (_sel: any, edits: { text: string }[]) => {
			if (edits.length) {
				value = edits[0]!.text;
				version++;
				for (const l of listeners) l();
			}
			return null;
		},
		onDidChangeContent: (fn: () => void) => {
			listeners.push(fn);
			return { dispose: () => {} };
		},
		onWillDispose: () => ({ dispose: () => {} }),
		detectIndentation: () => {},
		isDisposed: () => disposed,
		dispose: () => {
			disposed = true;
			mockModels.delete(uri.toString());
		},
	};
	mockModels.set(uri.toString(), model);
	return model;
}

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: MockRange,
	Selection: MockRange,
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: MockUri,
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	languages: noopProxy({ getLanguages: () => [] }),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
		getEditors: () => [],
		ScrollType: { Immediate: 1 },
		createModel: (text: string, language: string, uri: MockUri) => createMockModel(text, language, uri),
		getModels: () => [...mockModels.values()],
		getModel: (uri: MockUri) => mockModels.get(uri.toString()) ?? null,
		setModelLanguage: () => {},
		setModelMarkers: () => {},
		getModelMarkers: () => [],
	}),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));

let askHandler: (prompt: string, initial?: string) => Promise<string | null> | string | null = () => null;
let chooseHandler: (prompt: string, options?: string[], opts?: any) => Promise<string | null> | string | null = () => null;
let quickPickHandler: (options: any) => Promise<any> | any = () => null;
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => ({
	ask: async (prompt: string, initial?: string) => askHandler(prompt, initial),
	choose: async (prompt: string, options?: string[], opts?: any) => chooseHandler(prompt, options, opts),
	quickPick: async (options: any) => quickPickHandler(options),
	quickPickMany: async () => null,
	browseWorkspaceFile: async () => null,
}));

afterAll(() => {
	if (origLocation === undefined) delete (globalThis as any).location;
	else (globalThis as any).location = origLocation;
	if (origLocalStorage === undefined) delete (globalThis as any).localStorage;
	else (globalThis as any).localStorage = origLocalStorage;
});

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

async function withMockBackendWs<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: (ctx: { push: <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => void }) => Promise<T>,
): Promise<T> {
	const clients = new Set<any>();
	const server = Bun.serve({
		port: 0,
		fetch(req, srv) {
			if (srv.upgrade(req)) return undefined;
			return new Response("ok");
		},
		websocket: {
			open(ws) {
				clients.add(ws);
			},
			close(ws) {
				clients.delete(ws);
			},
			async message(ws, raw) {
				const call = JSON.parse(String(raw)) as { id: number; method: string; args: unknown[] };
				try {
					const result = await handler(call.method, call.args);
					ws.send(JSON.stringify({ id: call.id, result }));
				} catch (err: any) {
					ws.send(JSON.stringify({ id: call.id, error: String(err?.message ?? err) }));
				}
			},
		},
	});
	const prevLoc = (globalThis as any).window.location;
	const prevGlobalLoc = (globalThis as any).location;
	const nextLoc = {
		protocol: "http:",
		host: `127.0.0.1:${server.port}`,
		href: `http://127.0.0.1:${server.port}/`,
	};
	(globalThis as any).window.location = nextLoc;
	(globalThis as any).location = nextLoc;
	const { connect } = await import("../src/view/backend");
	connect();
	const deadline = Date.now() + 2000;
	while (clients.size === 0 && Date.now() < deadline) await Bun.sleep(5);
	const push = <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => {
		const msg = JSON.stringify({ event, payload });
		for (const ws of clients) ws.send(msg);
	};
	try {
		return await fn({ push });
	} finally {
		for (const ws of clients) {
			try {
				ws.close();
			} catch {}
		}
		server.stop(true);
		(globalThis as any).window.location = prevLoc;
		if (prevGlobalLoc === undefined) delete (globalThis as any).location;
		else (globalThis as any).location = prevGlobalLoc;
	}
}

const { setState, state, documents, openFile, closeTab, activePath } = await import("../src/view/state");
const {
	canTrashInHost,
	discard,
	discardMany,
	gitFailure,
	gitRepos,
	gitStatus,
	refreshGit,
	showChange,
} = await import("../src/view/git");
const { closeReview, openComparison, openReview, review } = await import("../src/view/editor/Review");
const { gitStashForRepo, gitSwitchBranchForRepo, runCommand } = await import("../src/view/commands");
const { useGitMarks } = await import("../src/view/editor/gitMarks");

// =============================================================================
// 1. Pure View Helpers (B3, B9, B10, Q5, Q7b)
// =============================================================================
describe("View pure helpers: CSV LCS diff, Escape guard, multi-root paths, draft pruning & folder menus", () => {
	test("[REQ-15][STATE-10] diffCsvTables aligns unique keys and uses Myers LCS fallback when col-0 has duplicates or blanks (Q7b)", () => {
		// Unique col-0 alignment
		const unique = diffCsvTables("id,name\n1,Alpha\n2,Beta\n", "id,name\n1,Alpha\n2,Beta2\n3,Gamma\n");
		expect(unique.stats).toEqual({ added: 1, removed: 0, modified: 1, same: 1 });

		// Duplicate col-0 keys with a row inserted at top: LCS aligns unchanged rows instead of cascading every row!
		const dupBefore = "group,value\nA,one\nA,two\nA,three\n";
		const dupAfter = "group,value\nA,inserted\nA,one\nA,two\nA,three\n";
		const dup = diffCsvTables(dupBefore, dupAfter);
		expect(dup.stats.same).toBe(3);
		expect(dup.stats.added).toBe(1);
		expect(dup.stats.removed).toBe(0);
		expect(dup.stats.modified).toBe(0);

		// Blank col-0 keys with a middle insertion
		const blankBefore = "key,note\n,first\n,second\n";
		const blankAfter = "key,note\n,first\n,mid\n,second\n";
		const blank = diffCsvTables(blankBefore, blankAfter);
		expect(blank.stats.same).toBe(2);
		expect(blank.stats.added).toBe(1);

		// Header change + TSV tab parsing
		const tsv = diffCsvTables("a\tb\n1\t2\n", "a\tB\n1\t2\n");
		expect(tsv.headers[1]!.changed).toBe(true);
		expect(tsv.stats.same).toBe(1);
	});

	test("[REQ-14][REQ-16][CTR-10] shouldCloseComparisonOnEscape enforces ADR 0034 priority and read-only guard (Q5)", () => {
		const base = {
			isCompare: true,
			key: "Escape",
			defaultPrevented: false,
			isComposing: false,
			modalOpen: false,
			inInteractiveTarget: false,
		};
		expect(shouldCloseComparisonOnEscape(base)).toBe(true);
		expect(shouldCloseComparisonOnEscape({ ...base, isCompare: false })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, key: "Enter" })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, defaultPrevented: true })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, isComposing: true })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, modalOpen: true })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, inInteractiveTarget: true })).toBe(false);
	});

	test("[REQ-19] relPathInRepo & folderTrailInRepo resolve shared-repo multi-root paths cleanly without ../ leaks (B10)", () => {
		const folderRoots = ["/work/monorepo/pkgA", "/work/monorepo/pkgB"];
		const repoTop = "/work/monorepo";
		expect(relPathInRepo("/work/monorepo/pkgB/src/Calc.ssl", "/work/monorepo/pkgA", repoTop, folderRoots)).toBe("pkgB/src/Calc.ssl");
		expect(relPathInRepo("/work/monorepo/pkgA/src/Main.ssl", "/work/monorepo/pkgA", repoTop, folderRoots)).toBe("src/Main.ssl");
		expect(folderTrailInRepo("/work/monorepo/pkgB/src/Calc.ssl", "/work/monorepo/pkgA", repoTop, folderRoots)).toBe("pkgB/src");
		expect(relPathInRepo("/work/single/src/Main.ssl", "/work/single")).toBe("src/Main.ssl");
	});

	test("[REQ-19] pruneRepoDrafts retains drafts for surviving roots on live folder add/remove and drops removed roots (B3)", () => {
		const prev = { "/ws/a": "WIP A", "/ws/b": "WIP B", "/ws/old": "Old" };
		expect(pruneRepoDrafts(prev, ["/ws/a", "/ws/c"])).toEqual({ "/ws/a": "WIP A" });
		expect(pruneRepoDrafts(prev, ["/ws/x"])).toEqual({});
	});

	test("[REQ-11][CTR-10] folderRowMenuEntries exposes keyboard-accessible Stage/Unstage/Discard folder actions (B9)", () => {
		const vals = (entries: ReturnType<typeof folderRowMenuEntries>) =>
			entries.map((e) => (typeof e === "string" ? e : "value" in e ? e.value : e.label));
		expect(vals(folderRowMenuEntries({ staged: false, isMerge: false, readOnly: false, discardableCount: 2 }))).toEqual([
			"Stage",
			"separator",
			"Discard changes…",
		]);
		expect(vals(folderRowMenuEntries({ staged: false, isMerge: false, readOnly: false, discardableCount: 0 }))).toEqual([
			"Stage",
		]);
		expect(vals(folderRowMenuEntries({ staged: true, isMerge: false, readOnly: false, discardableCount: 2 }))).toEqual([
			"Unstage",
		]);
		expect(folderRowMenuEntries({ staged: false, isMerge: true, readOnly: false, discardableCount: 2 })).toEqual([]);
		expect(folderRowMenuEntries({ staged: false, isMerge: false, readOnly: true, discardableCount: 2 })).toEqual([]);
	});
});

// =============================================================================
// 2. Live View State & RPC Integration Tests (B1, B5, B7, B8, B12, Q1, Q2, Q3, Q7a)
// =============================================================================
describe("View state & RPC integration: ReviewView, discard, refreshGit, branch/stash, blame & gitMarks", () => {
	test("[REQ-14][REQ-16] openReview & openComparison switch state.centerView back to editors (B1)", async () => {
		setState((s) => {
			s.centerView = "settings";
		});
		flush();
		expect(snapshot(state).centerView).toBe("settings");

		const opened = await openComparison({
			title: "Diff A.ssl",
			path: "/ws/A.ssl",
			before: "old\n",
			after: "new\n",
			beforeLabel: "HEAD",
			afterLabel: "Working tree",
			language: "ssl",
		});
		flush();
		expect(opened).toBe(true);
		expect(snapshot(state).centerView).toBe("editors");
		expect(review()?.title).toBe("Diff A.ssl");

		closeReview();
		flush();
		expect(review()).toBeNull();

		setState((s) => {
			s.centerView = "graph";
		});
		flush();
		const openedActionable = await openReview({
			title: "Accept edit",
			path: "/ws/A.ssl",
			original: "old\n",
			proposed: "new\n",
			language: "ssl",
			onAccept: async () => {},
		});
		flush();
		expect(openedActionable).toBe(true);
		expect(snapshot(state).centerView).toBe("editors");
		closeReview();
		flush();
	});

	test("[REQ-06][ERR-08][STATE-08] browser host omits/blocks untracked trash and warns on unsaved edits in bulk discard (Q2, B8)", async () => {
		const calls: string[] = [];
		const ws: Workspace = {
			id: "ws-b8",
			root: "/ws",
			name: "ws",
			folders: [{ path: "/ws", name: "ws", primary: true }],
		};
		const st: GitStatus = {
			branch: "main",
			detached: false,
			initial: false,
			ahead: 0,
			behind: 0,
			files: [
				{ path: "/ws/tracked.ssl", staged: null, unstaged: "modified" },
				{ path: "/ws/new.ssl", staged: null, unstaged: "untracked" },
			],
		};

		await withMockBackendWs(
			async (method, args) => {
				calls.push(method);
				if (method === "read") return { text: "saved-disk\n", encoding: "utf8", binary: false, size: 11, mtime: 100 };
				if (method === "gitStatus") return st;
				if (method === "gitDiscard") return undefined;
				if (method === "sizes") {
					const paths = Array.isArray(args[0]) ? (args[0] as string[]) : [String(args[0])];
					return Object.fromEntries(paths.map((p) => [p, 11]));
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
					s.info = { host: "browser", platform: "linux", app: "test" } as any;
					s.messages = [];
				});
				flush();
				expect(canTrashInHost()).toBe(false);

				// Single untracked discard in browser host refuses without calling gitDiscard
				await discard({ path: "/ws/new.ssl", staged: null, unstaged: "untracked" });
				flush();
				expect(calls).not.toContain("gitDiscard");
				expect(snapshot(state).messages.some((m) => /desktop app|trash/i.test(m.text))).toBe(true);

				// Open tracked file and make it dirty -> bulk discard must name unsaved edits in confirmation prompt
				await openFile("/ws/tracked.ssl");
				documents.get("/ws/tracked.ssl")?.model.setValue("unsaved-in-editor\n");
				setState((s) => {
					s.dirty["/ws/tracked.ssl"] = true;
				});
				flush();

				let seenPrompt = "";
				chooseHandler = async (prompt, options) => {
					seenPrompt = prompt;
					return options?.[0] ?? null; // choose Discard
				};
				await discardMany([
					{ path: "/ws/tracked.ssl", staged: null, unstaged: "modified" },
					{ path: "/ws/new.ssl", staged: null, unstaged: "untracked" },
				]);
				expect(seenPrompt).toMatch(/unsaved/i);
				expect(seenPrompt).toContain("tracked.ssl");
				expect(calls.filter((c) => c === "gitDiscard").length).toBe(1);

				closeTab("/ws/tracked.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-18][REQ-19][ERR-01][STATE-01][STATE-08] refreshGit avoids double-polling single root and isolates multi-repo errors (B7)", async () => {
		const singleCalls: string[] = [];
		const singleWs: Workspace = {
			id: "ws-single",
			root: "/ws1",
			name: "ws1",
			folders: [{ path: "/ws1", name: "ws1", primary: true }],
		};
		const okStatus: GitStatus = { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };

		await withMockBackendWs(
			async (method) => {
				singleCalls.push(method);
				if (method === "gitStatus") return okStatus;
				if (method === "gitRepos") return [{ root: "/ws1", name: "ws1", primary: true, readOnly: false, status: okStatus }];
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = singleWs;
				});
				flush();
				await refreshGit();
				expect(singleCalls.filter((c) => c === "gitStatus").length).toBe(1);
				expect(singleCalls.filter((c) => c === "gitRepos").length).toBe(0);
				expect(gitStatus()?.branch).toBe("main");
				expect(gitFailure()).toBe("");
			},
		);

		// Multi-root: broken secondary repo surfaces in gitFailure while healthy Primary stays intact
		const multiWs: Workspace = {
			id: "ws-multi",
			root: "/wsA",
			name: "multi",
			folders: [
				{ path: "/wsA", name: "RepoA", primary: true },
				{ path: "/wsB", name: "RepoB", primary: false },
			],
		};
		const multiRepos: WorkspaceGitRepo[] = [
			{ root: "/wsA", name: "RepoA", readOnly: false, status: okStatus },
			{ root: "/wsB", name: "RepoB", readOnly: false, status: null, error: "corrupt index" },
		];
		await withMockBackendWs(
			async (method) => {
				if (method === "gitRepos") return multiRepos;
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = multiWs;
				});
				flush();
				await refreshGit();
				expect(gitRepos()?.length).toBe(2);
				expect(gitStatus()?.branch).toBe("main");
				expect(gitFailure()).toContain("RepoB");
				expect(gitFailure()).toContain("corrupt index");

				// STATE-01: clearing workspace resets state cleanly
				setState((s) => {
					s.workspace = null;
				});
				flush();
				await refreshGit();
				expect(gitStatus()).toBeUndefined();
				expect(gitRepos()).toBeUndefined();
				expect(gitFailure()).toBe("");
			},
		);
	});

	test("[REQ-08][REQ-09][ERR-06] branch switch & stash confirm dirty files, support stash@{n} Apply/Pop, and reconcile clean tabs (Q1, Q3, B12)", async () => {
		const calls: { method: string; args: unknown[] }[] = [];
		let diskText = "branch-main\n";
		const ws: Workspace = {
			id: "ws-q13",
			root: "/ws",
			name: "ws",
			folders: [{ path: "/ws", name: "ws", primary: true }],
		};

		await withMockBackendWs(
			async (method, args) => {
				calls.push({ method, args });
				if (method === "read") return { text: diskText, encoding: "utf8", binary: false, size: diskText.length, mtime: 200 };
				if (method === "write") {
					diskText = String(args[1] ?? "");
					return { mtime: 201 };
				}
				if (method === "sizes") {
					const paths = Array.isArray(args[0]) ? (args[0] as string[]) : [String(args[0])];
					return Object.fromEntries(paths.map((p) => [p, diskText.length]));
				}
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, files: [] };
				if (method === "gitBranches") {
					return {
						current: "main",
						branches: [
							{ name: "main", current: true, lastSubject: "Main tip" },
							{ name: "feat/demo", current: false, lastSubject: "Feature tip" },
						],
					};
				}
				if (method === "gitCheckout") {
					diskText = "branch-feat\n";
					return { ok: true, message: "Switched to branch 'feat/demo'" };
				}
				if (method === "gitStash") {
					if (args[0] === "list") {
						return {
							ok: true,
							message: "2 stashes",
							entries: [
								{ ref: "stash@{0}", message: "WIP on main: latest" },
								{ ref: "stash@{1}", message: "WIP on main: older" },
							],
						};
					}
					diskText = "from-stash-1\n";
					return { ok: true, message: `Applied ${args[1]}` };
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
				});
				flush();
				await openFile("/ws/dirty.ssl");
				documents.get("/ws/dirty.ssl")?.model.setValue("edited-unsaved\n");
				setState((s) => {
					s.dirty["/ws/dirty.ssl"] = true;
				});
				flush();

				// Q1 Cancel: dirty confirm returns Cancel -> gitCheckout is NOT called
				quickPickHandler = async () => "feat/demo";
				chooseHandler = async () => "Cancel";
				await gitSwitchBranchForRepo("/ws");
				expect(calls.some((c) => c.method === "gitCheckout")).toBe(false);

				// Q1 Save all & continue -> writes dirty file, switches branch, and reconciles clean open tab to new branch text!
				chooseHandler = async () => "Save all & continue";
				const treeBefore = snapshot(state).treeVersion;
				await gitSwitchBranchForRepo("/ws");
				expect(calls.some((c) => c.method === "write")).toBe(true);
				expect(calls.some((c) => c.method === "gitCheckout" && c.args[0] === "feat/demo")).toBe(true);
				expect(documents.get("/ws/dirty.ssl")?.model.getValue()).toBe("branch-feat\n");
				expect(snapshot(state).treeVersion).toBeGreaterThan(treeBefore);

				// Q3: List stashes -> pick stash@{1} -> pick Apply stash@{1}
				const pickQueue = ["list", "stash@{1}", "apply"];
				quickPickHandler = async () => pickQueue.shift() ?? null;
				await gitStashForRepo("/ws");
				expect(calls.some((c) => c.method === "gitStash" && c.args[0] === "apply" && c.args[1] === "stash@{1}")).toBe(true);
				expect(documents.get("/ws/dirty.ssl")?.model.getValue()).toBe("from-stash-1\n");

				// ERR-06: Read-only repo hides Apply/Pop in stash entry follow-up menu (only Copy summary offered)
				setState((s) => {
					s.workspace = {
						...ws,
						folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }],
					};
				});
				flush();
				let seenFollowupItems: any[] = [];
				let pickStep = 0;
				quickPickHandler = async (opts) => {
					pickStep++;
					if (pickStep === 1) return "list";
					if (pickStep === 2) return "stash@{0}";
					seenFollowupItems = opts?.items ?? [];
					return null;
				};
				await gitStashForRepo("/ws");
				expect(seenFollowupItems.map((i) => i.value)).toEqual(["copy"]);

				closeTab("/ws/dirty.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-10] git-blame-line warns on dirty buffer and distinguishes past-EOF lines from untracked files (Q7a)", async () => {
		const ws: Workspace = {
			id: "ws-blame",
			root: "/ws",
			name: "ws",
			folders: [{ path: "/ws", name: "ws", primary: true }],
		};
		let blameResult: any = null;
		let seenBlameTitle = "";
		await withMockBackendWs(
			async (method) => {
				if (method === "read") return { text: "line1\nline2\n", encoding: "utf8", binary: false, size: 12, mtime: 100 };
				if (method === "gitBase") return "line1\nline2\n";
				if (method === "gitBlameLine") return blameResult;
				if (method === "gitStatus") return { branch: "main", detached: false, initial: false, files: [] };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
					s.messages = [];
				});
				flush();
				await refreshGit();
				await openFile("/ws/code.ssl");
				documents.get("/ws/code.ssl")?.model.setValue("line1\nline2\nline3\nline4\n");
				setState((s) => {
					s.dirty["/ws/code.ssl"] = true;
					s.cursor = { line: 4, column: 1 };
				});
				flush();
				expect(activePath()).toBe("/ws/code.ssl");

				// Cursor at line 4 while saved disk file only has 2 lines -> warns about past saved disk EOF
				blameResult = null;
				runCommand("git-blame-line");
				await Bun.sleep(40);
				flush();
				expect(snapshot(state).messages.some((m) => /past the end of the saved file|unsaved/i.test(m.text))).toBe(true);

				// Valid blame on dirty buffer surfaces dirty-buffer warning in QuickPick title
				setState((s) => {
					s.messages = [];
					s.cursor = { line: 1, column: 1 };
				});
				flush();
				blameResult = { sha: "1234567890abcdef1234567890abcdef12345678", shortSha: "1234567", author: "Dev", date: "2026-12-03", summary: "DEMO-5: fix" };
				quickPickHandler = async (opts) => {
					seenBlameTitle = String(opts?.title ?? "");
					return null;
				};
				runCommand("git-blame-line");
				await Bun.sleep(40);
				flush();
				expect(seenBlameTitle).toMatch(/unsaved edits.*saved disk line/i);

				closeTab("/ws/code.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-17][ERR-10] useGitMarks never inherits Primary repo for non-Git secondary folder and guards model swap/disposal (B5)", async () => {
		const baseCalls: string[] = [];
		const multiWs: Workspace = {
			id: "ws-marks",
			root: "/repoA",
			name: "marks",
			folders: [
				{ path: "/repoA", name: "RepoA", primary: true },
				{ path: "/plainB", name: "PlainB", primary: false },
			],
		};
		await withMockBackendWs(
			async (method, args) => {
				if (method === "gitRepos") {
					return [
						{ root: "/repoA", name: "RepoA", primary: true, readOnly: false, status: { branch: "main", detached: false, initial: false, files: [] } },
						{ root: "/plainB", name: "PlainB", primary: false, readOnly: false, status: null },
					];
				}
				if (method === "gitBase") {
					baseCalls.push(String(args[0]));
					return "orig\n";
				}
				if (method === "read") return { text: "changed\n", encoding: "utf8", binary: false, size: 8, mtime: 100 };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = multiWs;
				});
				flush();
				await refreshGit();
				await openFile("/plainB/note.ssl");
				await openFile("/repoA/tracked.ssl");
				const plainModel = documents.get("/plainB/note.ssl")!.model;
				const repoModel = documents.get("/repoA/tracked.ssl")!.model;
				let currentEditorModel: any = plainModel;
				const applied: any[] = [];
				let modelChangeCb: (() => void) | null = null;
				const fakeEditor: any = {
					getModel: () => currentEditorModel,
					createDecorationsCollection: () => ({
						set: (d: any[]) => applied.push(d),
						clear: () => applied.push([]),
					}),
					onDidChangeModel: (cb: () => void) => {
						modelChangeCb = cb;
						return { dispose: () => {} };
					},
					onDidChangeModelContent: () => ({ dispose: () => {} }),
				};
				const [activeMarkPath, setActiveMarkPath] = (await import("solid-js")).createSignal<string | null>("/plainB/note.ssl");
				const dispose = createRoot((d) => {
					useGitMarks(fakeEditor, activeMarkPath);
					return d;
				});
				flush();
				await Bun.sleep(20);
				// Non-Git secondary folder must NOT call gitBase by falling back to Primary!
				expect(baseCalls).toEqual([]);
				expect(modelChangeCb).not.toBeNull();

				// Switch to a tracked file in RepoA while editor still holds plainModel (mismatched model!) -> marks MUST clear, not draw onto wrong model!
				setActiveMarkPath("/repoA/tracked.ssl");
				flush();
				await Bun.sleep(20);
				expect(baseCalls).toContain("/repoA/tracked.ssl");
				expect(applied.at(-1)).toEqual([]);

				// Now editor swaps to matching repoModel and fires onDidChangeModel -> marks draw cleanly!
				currentEditorModel = repoModel;
				modelChangeCb!();
				expect(applied.at(-1)?.length).toBeGreaterThan(0);

				// Disposing model + firing model change clears marks cleanly without throwing (ERR-10)
				repoModel.dispose();
				modelChangeCb!();
				expect(applied.at(-1)).toEqual([]);

				dispose();
				closeTab("/plainB/note.ssl");
				closeTab("/repoA/tracked.ssl");
				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});
});

// =============================================================================
// 3. 27-Theme WCAG AA Contrast Sweep & View Wiring Contracts (B2, B4, B6, Q4, Q6, Q8)
// =============================================================================
describe("27-theme WCAG AA contrast sweep, XSS guard & panel/StatusBar contracts", () => {
	function blendHex(fgHex: string, bgHex: string, alpha: number): string {
		const parse = (h: string) => [
			Number.parseInt(h.slice(1, 3), 16),
			Number.parseInt(h.slice(3, 5), 16),
			Number.parseInt(h.slice(5, 7), 16),
		];
		const [fr, fg, fb] = parse(fgHex);
		const [br, bg, bb] = parse(bgHex);
		const mix = (a: number, b: number) => Math.round(a * alpha + b * (1 - alpha)).toString(16).padStart(2, "0");
		return `#${mix(fr!, br!)}${mix(fg!, bg!)}${mix(fb!, bb!)}`;
	}

	test("[CTR-10][REQ-15] Markdown & CSV Review diff surfaces and Source Control badges pass WCAG AA (>= 4.5:1) across all 27 built-in themes (B4)", () => {
		const allThemes = [
			...allOklchThemes().map((t) => ({
				name: t.name,
				s: {
					bg: t.studio.editorBg,
					panelBg: t.studio.panelBg,
					fg: t.studio.editorFg,
					strongFg: t.studio.editorStrong,
					ok: t.studio.editorOk,
					error: t.studio.editorError,
					warning: t.studio.editorWarning,
					chromeOk: t.studio.ok,
					chromeError: t.studio.error,
					chromeWarning: t.studio.warning,
				},
			})),
			...(
				[
					["Classic Dark", dark],
					["Classic Light", light],
				] as const
			).map(([name, t]) => ({
				name,
				s: {
					bg: t.colors["editor.background"]!,
					panelBg: t.colors["panel.background"] ?? t.colors["sideBar.background"]!,
					fg: t.colors["editor.foreground"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					ok: t.colors["testing.iconPassed"]!,
					error: t.colors["editorError.foreground"]!,
					warning: t.colors["editorWarning.foreground"]!,
					chromeOk: t.colors["testing.iconPassed"]!,
					chromeError: t.colors["editorError.foreground"]!,
					chromeWarning: t.colors["editorWarning.foreground"]!,
				},
			})),
		];
		expect(allThemes.length).toBe(27);

		const failures: string[] = [];
		for (const { name, s } of allThemes) {
			const mdModBg = blendHex(s.warning, s.bg, 0.08);
			const pairs: [string, string, string][] = [
				["md-diff-del", s.strongFg, blendHex(s.error, s.bg, 0.12)],
				["md-diff-ins", s.strongFg, blendHex(s.ok, s.bg, 0.12)],
				["md-diff-del-on-modified", s.strongFg, blendHex(s.error, mdModBg, 0.12)],
				["md-diff-ins-on-modified", s.strongFg, blendHex(s.ok, mdModBg, 0.12)],
				["csv-diff-old", s.strongFg, blendHex(s.error, s.bg, 0.12)],
				["csv-diff-new", s.strongFg, blendHex(s.ok, s.bg, 0.12)],
				["csv-row-added", s.fg, blendHex(s.ok, s.bg, 0.12)],
				["csv-row-removed", s.fg, blendHex(s.error, s.bg, 0.12)],
				["csv-cell-changed", s.fg, blendHex(s.warning, s.bg, 0.14)],
				["csv-stat.added", s.chromeOk, s.panelBg],
				["csv-stat.removed", s.chromeError, s.panelBg],
				["csv-stat.modified", s.chromeWarning, s.panelBg],
				["review-rendered-pane-label", s.strongFg, s.bg],
			];
			for (const [label, fg, bg] of pairs) {
				const ratio = contrast(fg, bg);
				if (ratio < TEXT) failures.push(`${name} ${label}: ${ratio.toFixed(2)} < ${TEXT}`);
			}
		}
		expect(failures).toEqual([]);
	});

	test("[CTR-07][CTR-10][REQ-14][REQ-15] Review.tsx has no inline <style> override, enforces strict DOMPurify config & wires shell Escape", () => {
		const revSrc = readSrc("src/view/editor/Review.tsx");
		expect(revSrc).not.toContain("<style>");
		expect(revSrc).toContain("FORBID_TAGS");
		expect(revSrc).toContain("FORBID_ATTR");
		expect(revSrc).toContain("shouldCloseComparisonOnEscape");
		expect(revSrc).toContain('s.centerView = "editors"');
		const cssSrc = readSrc("src/view/style.css");
		expect(cssSrc).toMatch(/\.review-csv-table \.csv-row-removed\s*\{[^}]*color:\s*var\(--fg\)/);
		expect(cssSrc).toMatch(/\.md-diff-del\s*\{[^}]*color:\s*var\(--strong-fg\)/);
		expect(cssSrc).toMatch(/\.md-diff-ins\s*\{[^}]*color:\s*var\(--strong-fg\)/);
	});

	test("[REQ-11][REQ-12][REQ-13][REQ-18][REQ-19][CTR-10] Git.tsx & StatusBar.tsx wire multi-repo overflow, Primary banners, Graph a11y & count tooltip", () => {
		const gitSrc = readSrc("src/view/panels/Git.tsx");
		expect(gitSrc).toContain("makeForRepo(activeRepo)");
		expect(gitSrc).toContain("draftMessageForRepo(activeRepo)");
		expect(gitSrc).toContain("<Show when={isPrim()}>\n\t\t\t\t\t\t\t\t\t<BranchMismatchBanner />\n\t\t\t\t\t\t\t\t\t<DocDriftAdvisory />");
		expect(gitSrc).toContain("props.repo.error");
		expect(gitSrc).toContain('aria-expanded={c.files.length > 0 ? (expanded() ? "true" : "false") : undefined}');
		expect(gitSrc).toContain("folderMenu(");

		const statusSrc = readSrc("src/view/StatusBar.tsx");
		expect(statusSrc).toContain("if (hit?.status) return hit;");
		expect(statusSrc).toContain("total changed");
	});

	test("[REQ-15][CTR-10][REQ-06][ERR-08][REQ-03][ERR-01][REQ-07][REQ-19] Pass 1 QA D1/D2/D5/D6 ratchets: narrow Rendered MD stacking, unfiltered discardMany, staged submodule showChange & error-gated Init CTA", async () => {
		// D1: narrow (<=720px) Rendered Markdown split stacks as flex-column with min-height: auto & flex: none (zero pane overlap)
		const cssSrc = readSrc("src/view/style.css");
		const narrowBlock = cssSrc.slice(cssSrc.indexOf("@media (max-width: 720px)"), cssSrc.indexOf(".review-csv-wrap"));
		expect(narrowBlock).toMatch(/\.review-rendered-split\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/);
		expect(narrowBlock).toMatch(/\.review-rendered-pane\s*\{[^}]*min-height:\s*auto/);
		expect(narrowBlock).toMatch(/\.review-rendered-pane\s*\{[^}]*flex:\s*none/);

		// D2: Git.tsx passes unfiltered lists (ordinaryChanges/rOrdinary/folder.files) to discardMany so browser-host untracked skip notice fires
		const gitSrc = readSrc("src/view/panels/Git.tsx");
		expect(gitSrc).not.toContain("discardMany(discardableChanges()");
		expect(gitSrc).not.toContain("discardMany(rDiscardable()");
		expect(gitSrc).not.toContain("discardMany(folderDiscardable()");
		expect(gitSrc).not.toContain("discardMany(discardable,");
		expect(gitSrc).toContain("discardMany(ordinaryChanges()");
		expect(gitSrc).toContain("discardMany(rOrdinary()");
		expect(gitSrc).toContain("discardMany(folderNode().files");

		// D5: showChange in src/view/git.ts guards staged tracked submodules with ownRepositoryNote too (verified behaviorally below)
		const viewGitSrc = readSrc("src/view/git.ts");
		expect(viewGitSrc).toContain('if (staged && isOwnRepository(file)) return notify(ownRepositoryNote(file, "There is no change of it to show here."));');

		// D6/D8: single-root Initialize CTA is gated by !gitFailure() and overflow menu gates via canOfferGitInit
		expect(gitSrc).toContain("!multiRepo() && currentStatus() === null && !gitFailure()");
		expect(gitSrc).toContain("canOfferGitInit(");
	});

	test("[REQ-10][REQ-06][ERR-08] Pass 1 QA D2 & D3 behavioral ratchets: 1-tracked+1-untracked browser skip notice & git-blame-line trailing-newline line 3 EOF + non-Git secondary folder", async () => {
		// D2 behavioral: 1 tracked + 1 untracked in browser host must show desktop-only skip notice in choose()
		const ws: Workspace = {
			id: "ws-qa-d2d3",
			root: "/repoA",
			name: "qa",
			folders: [
				{ path: "/repoA", name: "RepoA", primary: true },
				{ path: "/plainB", name: "PlainB", primary: false },
			],
		};
		const baseCalls: string[] = [];
		await withMockBackendWs(
			async (method, args) => {
				if (method === "read") return { text: "line1\nline2\n", encoding: "utf8", binary: false, size: 12, mtime: 100 };
				if (method === "gitBase") {
					baseCalls.push(String(args[0]));
					return "line1\nline2\n";
				}
				if (method === "gitBlameLine") return null;
				if (method === "gitRepos") {
					return [
						{ root: "/repoA", name: "RepoA", readOnly: false, status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] } },
						{ root: "/plainB", name: "PlainB", readOnly: false, status: null },
					];
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = ws;
					s.info = { host: "browser", platform: "linux", app: "test" } as any;
					s.messages = [];
				});
				flush();
				await refreshGit();

				// D2: 1 tracked + 1 untracked -> choose() prompt MUST mention 1 untracked file skipped!
				let promptSeen = "";
				chooseHandler = async (p) => {
					promptSeen = p;
					return null;
				};
				await discardMany([
					{ path: "/repoA/a.ssl", staged: null, unstaged: "modified" },
					{ path: "/repoA/new.ssl", staged: null, unstaged: "untracked" },
				]);
				expect(promptSeen).toMatch(/1 untracked file is skipped.*desktop app/i);

				// D3 (1): "line1\nline2\n" has 2 lines on disk; cursor on line 3 MUST report past EOF (2 lines)!
				await openFile("/repoA/twoLines.ssl");
				setState((s) => {
					s.cursor = { line: 3, column: 1 };
					s.messages = [];
				});
				flush();
				runCommand("git-blame-line");
				await Bun.sleep(40);
				flush();
				const msgs = snapshot(state).messages.map((m) => m.text);
				expect(msgs.some((t) => /past the end of the saved file on disk \(2 lines\)/i.test(t))).toBe(true);
				closeTab("/repoA/twoLines.ssl");

				// D3 (2): file in non-Git secondary folder (/plainB) MUST NOT fall back to Primary or call gitBase
				baseCalls.length = 0;
				await openFile("/plainB/plain.ssl");
				setState((s) => {
					s.cursor = { line: 3, column: 1 };
					s.messages = [];
				});
				flush();
				runCommand("git-blame-line");
				await Bun.sleep(40);
				flush();
				expect(baseCalls).toEqual([]);
				expect(snapshot(state).messages.some((m) => /outside Git or untracked/i.test(m.text))).toBe(true);
				closeTab("/plainB/plain.ssl");

				// D5 behavioral: showChange on a STAGED tracked submodule notifies ownRepositoryNote without calling gitBase
				baseCalls.length = 0;
				setState((s) => {
					s.messages = [];
				});
				flush();
				await showChange({ path: "/repoA/libs/submod", staged: "modified", unstaged: null, repository: true }, true);
				flush();
				expect(baseCalls).toEqual([]);
				expect(snapshot(state).messages.some((m) => /repository of its own/i.test(m.text))).toBe(true);

				setState((s) => {
					s.workspace = null;
				});
				flush();
			},
		);
	});

	test("[REQ-15][CTR-10][ERR-01][REQ-07][REQ-19] Pass 2 QA D7 & D8 ratchets: .diff-sides wraps cleanly at narrow width & multi-repo Init CTA isolates sibling repo errors", async () => {
		// D7: .diff-sides & .diff-size allow wrapping cleanly without right-edge clipping, and narrow <=720px hides duplicate .diff-sides.rendered
		const cssSrc = readSrc("src/view/style.css");
		expect(cssSrc).toMatch(/\.diff-sides\s*>\s*span\s*\{[^}]*min-width:\s*0/);
		expect(cssSrc).toMatch(/\.diff-sides\.inline\s*\{[^}]*flex-wrap:\s*wrap/);
		const diffSizeRule = /\.diff-sides\s+\.diff-size\s*\{[^}]*\}/.exec(cssSrc)?.[0] ?? "";
		expect(diffSizeRule).not.toContain("white-space: nowrap");
		expect(diffSizeRule).toMatch(/overflow-wrap:\s*break-word/);
		const lastChildRule = /\.diff-sides:not\(\.inline\)\s*>\s*span:last-child\s*\{[^}]*\}/.exec(cssSrc)?.[0] ?? "";
		expect(lastChildRule).not.toContain("white-space: nowrap");
		const narrowBlock = cssSrc.slice(cssSrc.indexOf("@media (max-width: 720px)"), cssSrc.indexOf(".review-csv-wrap"));
		expect(narrowBlock).toMatch(/\.diff-sides\.rendered\s*\{[^}]*display:\s*none/);

		// D8: canOfferGitInit isolates sibling repo errors in multi-root mode while still blocking single-root gitFailure
		const gitTreeMod = await import("../src/view/panels/gitTree");
		const canOfferGitInit = (gitTreeMod as any).canOfferGitInit as (o: { multiRepo: boolean; gitFailure: string; repoError?: string }) => boolean;
		expect(typeof canOfferGitInit).toBe("function");
		expect(canOfferGitInit({ multiRepo: false, gitFailure: "", repoError: undefined })).toBe(true);
		expect(canOfferGitInit({ multiRepo: false, gitFailure: "git missing", repoError: undefined })).toBe(false);
		expect(canOfferGitInit({ multiRepo: true, gitFailure: "RepoB: corrupt index", repoError: "corrupt index" })).toBe(false);
		expect(canOfferGitInit({ multiRepo: true, gitFailure: "RepoB: corrupt index", repoError: undefined })).toBe(true);
		expect(readSrc("src/view/panels/Git.tsx")).toContain("canOfferGitInit(");
	});
});
