// Deterministic view-layer, workflow, Read-Only Primary, Docs panel, RowMenu,
// 27-theme WCAG AA contrast, and source-invariant assurance tests for
// Working Documents, Tickets & Exports.
// Spec: docs/features/working-documents-tickets-and-exports.md
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import { linksTo as backendLinksTo, listDocs, readProject } from "../src/bun/project";
import { WorkspaceFiles } from "../src/bun/workspace";
import { BOUNDARY, contrast, TEXT } from "../src/shared/contrast";
import { normalizeMenuEntries, placeMenu, placeSubmenu } from "../src/shared/contextMenu";
import { applyMultiSelectClick } from "../src/shared/docSelection";
import { checkTables } from "../src/shared/docTables";
import { inlineExportStyles } from "../src/shared/docExport";
import { withFrontMatter } from "../src/shared/frontMatter";
import { MENU_BAR } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { isActiveWorkDoc } from "../src/shared/projectDocs";
import { DEFAULT_SETTINGS, type DocFile, type Project } from "../src/shared/protocol";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import { foldedFrom, moveIndex, treeStep, typeAhead, withFold } from "../src/view/panels/rowMoves";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";
import { formatter, pinnedServer } from "./pinnedFormatter";

const REPO_ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// Capture ALL global descriptors BEFORE mutating so tests never pollute other files in alphabetical 3-OS CI runs (C2-D12).
const SAVED_GLOBAL_KEYS = [
	"window",
	"document",
	"location",
	"localStorage",
	"self",
	"navigator",
	"HTMLElement",
	"Element",
	"MutationObserver",
	"ResizeObserver",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
] as const;
const savedGlobalDescriptors = SAVED_GLOBAL_KEYS.map(
	(k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const,
);
const restoreGlobals = () => {
	for (const [k, desc] of savedGlobalDescriptors) {
		if (desc) Object.defineProperty(globalThis, k, desc);
		else delete (globalThis as any)[k];
	}
};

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
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
	if (!(globalThis as any).window.location) {
		(globalThis as any).window.location = { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" };
	}
}
if (typeof (globalThis as any).location === "undefined") {
	(globalThis as any).location = (globalThis as any).window.location;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
		head: { append() {}, appendChild() {} },
		body: { style: {}, appendChild() {}, removeChild() {} },
		activeElement: null,
		getElementById: () => null,
		createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {}, removeEventListener() {}, click() {}, remove() {}, getContext: () => null }),
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
} else {
	if (typeof (globalThis as any).document.querySelector !== "function") (globalThis as any).document.querySelector = () => null;
	if (typeof (globalThis as any).document.addEventListener !== "function") (globalThis as any).document.addEventListener = () => {};
	if (typeof (globalThis as any).document.removeEventListener !== "function") (globalThis as any).document.removeEventListener = () => {};
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}
if (typeof (globalThis as any).navigator === "undefined") {
	(globalThis as any).navigator = { platform: "Linux x86_64", userAgent: "bun-test", clipboard: {} };
}
if (typeof (globalThis as any).HTMLElement === "undefined") {
	(globalThis as any).HTMLElement = class {};
}
if (typeof (globalThis as any).MutationObserver === "undefined") {
	(globalThis as any).MutationObserver = class {
		observe() {}
		disconnect() {}
	};
}
if (typeof (globalThis as any).ResizeObserver === "undefined") {
	(globalThis as any).ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
if (typeof (globalThis as any).requestAnimationFrame === "undefined") {
	(globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0) as any;
	(globalThis as any).cancelAnimationFrame = (id: any) => clearTimeout(id);
}
if (typeof (globalThis as any).getComputedStyle === "undefined") {
	(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
}

const fakeModels = new Map<string, any>();
const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};
const parseUri = (raw: string) =>
	raw.startsWith("file://") ? makeUri("file", raw.slice("file://".length)) : makeUri("untitled", raw);

class FakeRange {
	constructor(
		public startLineNumber: number,
		public startColumn: number,
		public endLineNumber: number,
		public endColumn: number,
	) {}
	static fromPositions(a: { lineNumber: number; column: number }, b: { lineNumber: number; column: number }) {
		return new FakeRange(a.lineNumber, a.column, b.lineNumber, b.column);
	}
}

function createFakeModel(text: string, lang: string, uri: ReturnType<typeof makeUri>) {
	let value = text;
	let eol: "\n" | "\r\n" = text.includes("\r\n") ? "\r\n" : "\n";
	let version = 1;
	let disposed = false;
	const listeners = new Set<(e: any) => void>();
	const disposeListeners = new Set<() => void>();
	const model = {
		uri,
		getValue: () => value,
		setValue(v: string) {
			value = v;
			version++;
			for (const cb of [...listeners]) cb({ changes: [{ range: model.getFullModelRange(), rangeLength: 0, text: v }] });
		},
		getEOL: () => eol,
		setEOL(seq: number) {
			eol = seq === 1 ? "\r\n" : "\n";
		},
		getLanguageId: () => lang,
		getVersionId: () => version,
		getAlternativeVersionId: () => version,
		detectIndentation() {},
		getLineCount: () => value.split(/\r?\n/).length,
		getLineMaxColumn: (line: number) => (value.split(/\r?\n/)[line - 1]?.length ?? 0) + 1,
		getPositionAt(offset: number) {
			const before = value.slice(0, Math.max(0, offset));
			const lines = before.split(/\r?\n/);
			return { lineNumber: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
		},
		getFullModelRange() {
			const lines = value.split(/\r?\n/);
			return new FakeRange(1, 1, lines.length, (lines[lines.length - 1]?.length ?? 0) + 1);
		},
		getOptions: () => ({ tabSize: 4, insertSpaces: false }),
		isDisposed: () => disposed,
		pushStackElement() {},
		pushEditOperations(_before: any[], edits: { range: any; text: string }[]) {
			for (const edit of edits) {
				const lines = value.split(eol);
				const offsetOf = (ln: number, col: number) => {
					let off = 0;
					for (let i = 0; i < ln - 1; i++) off += (lines[i]?.length ?? 0) + eol.length;
					return off + (col - 1);
				};
				const from = offsetOf(edit.range.startLineNumber, edit.range.startColumn);
				const to = offsetOf(edit.range.endLineNumber, edit.range.endColumn);
				value = value.slice(0, from) + edit.text + value.slice(to);
			}
			version++;
			for (const cb of [...listeners]) cb({ changes: edits });
			return null;
		},
		onDidChangeContent(cb: (e: any) => void) {
			listeners.add(cb);
			return { dispose: () => void listeners.delete(cb) };
		},
		onWillDispose(cb: () => void) {
			disposeListeners.add(cb);
			return { dispose: () => void disposeListeners.delete(cb) };
		},
		dispose() {
			if (disposed) return;
			for (const cb of [...disposeListeners]) cb();
			disposed = true;
			fakeModels.delete(uri.toString());
		},
	};
	fakeModels.set(uri.toString(), model);
	return model;
}

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: FakeRange,
	Position: class {
		constructor(
			public lineNumber: number,
			public column: number,
		) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: { from: () => ({}), file: (p: string) => makeUri("file", p), parse: parseUri },
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
		SymbolKind: { Function: 11, Method: 5, Constructor: 8, Namespace: 2 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModel: (uri: { toString(): string }) => fakeModels.get(uri.toString()) ?? null,
		getModels: () => [...fakeModels.values()],
		createModel: createFakeModel,
		setModelLanguage: () => {},
		setModelMarkers: () => {},
		getModelMarkers: () => [],
		onDidCreateModel: () => ({ dispose() {} }),
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(REPO_ROOT, "src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));

const dialogsRealUrl = "../src/view/dialogs.tsx";
const { createFileBrowserState: realCreateFileBrowserState } = (await import(`${dialogsRealUrl}?wdocsReal`)) as typeof import("../src/view/dialogs");

// Full DialogQueue.unified-backed dialogs.tsx override so 3-OS alphabetical/non-alphabetical CI
// never sees missing exports or a poisoned dialog stub (C3-D12).
let activeTestOverlay: DialogOverlay | null = null;
const testDialogQueue = DialogQueue.unified((ov) => {
	activeTestOverlay = ov;
});
const drainTestDialogs = () => {
	while (activeTestOverlay) testDialogQueue.finishOverlay(activeTestOverlay, null);
};
let dialogSuiteActive = true;
let askHandler: (prompt: string, initial?: string) => Promise<string | null> | string | null = () => null;
let chooseHandler: (prompt: string, options?: string[], opts?: any) => Promise<string | null> | string | null = () => null;
let quickPickHandler: (options: any) => Promise<any> | any = () => null;
let quickPickManyHandler: (options: any) => Promise<any> | any = () => null;
function workingDocsDialogsExports() {
	return withBrowse({
		currentDialogOverlay: () => activeTestOverlay,
		finishDialogOverlay: (overlay: DialogOverlay, value: unknown) => testDialogQueue.finishOverlay(overlay, value),
		createFileBrowserState: realCreateFileBrowserState,
		ask: (prompt: string, initial = "", options?: { secret?: boolean }) =>
			dialogSuiteActive ? Promise.resolve(askHandler(prompt, initial)) : testDialogQueue.ask(prompt, initial, options),
		choose: (prompt: string, options: string[] = [], opts?: { danger?: string; details?: Record<string, string> }) =>
			dialogSuiteActive ? Promise.resolve(chooseHandler(prompt, options, opts)) : testDialogQueue.choose(prompt, options, opts),
		quickPick: (options: any) =>
			dialogSuiteActive
				? Promise.resolve(options?.canPickMany ? quickPickManyHandler(options) : quickPickHandler(options))
				: options?.canPickMany
					? testDialogQueue.quickPickMany(options)
					: testDialogQueue.quickPick(options),
		quickPickMany: (options: any) =>
			dialogSuiteActive ? Promise.resolve(quickPickManyHandler(options)) : testDialogQueue.quickPickMany(options),
		browseWorkspaceFile: (options: any) =>
			dialogSuiteActive ? Promise.resolve(null) : testDialogQueue.browseWorkspaceFile(options),
		Dialogs: () => null,
		FileBrowserModal: () => null,
	});
}
function installWorkingDocsDialogsMock() {
	mock.module(resolve(REPO_ROOT, "src/view/dialogs.tsx"), workingDocsDialogsExports);
}
installWorkingDocsDialogsMock();

const { connect, disconnectForTest } = await import("../src/view/backend");
const { closeReview } = await import("../src/view/editor/Review");
const {
	canonical,
	dismiss,
	documents,
	forgetKeptRecord,
	handleRemoteWorkspaceChange,
	historyChanged,
	isPrimaryReadOnly,
	isWorkspaceSettingsReadOnly,
	openFile,
	setState,
	state,
	workspaceKey,
	workspaceResetEpoch,
} = await import("../src/view/state");
const { useDocAudit, docAuditData } = await import("../src/view/docAudit");
const { createFileWithText, docs, newDocIn, newFolderIn, useProject } = await import("../src/view/project");
const { recall, remember } = await import("../src/view/graph/canvas");
const { DocMark, FileMark } = await import("../src/view/FileMark");
const { itemsOf } = await import("../src/view/MenuBar");
const { chooseFromMenu, RowMenu, rowMenuOpen } = await import("../src/view/panels/RowMenu");
const viewDocs = await import("../src/view/projectDocs");
const docsPanel = await import("../src/view/panels/Docs");
const { linksTo } = await import("../src/view/linksTo");
const sessionModule = await import("../src/view/lsp/session");

const origWorkspace = snapshot(state).workspace;
const origProject = snapshot(state).project;
const origSettings = structuredClone(snapshot(state).settings);

beforeAll(() => {
	dialogSuiteActive = true;
	installWorkingDocsDialogsMock();
});

beforeEach(() => {
	dialogSuiteActive = true;
	installWorkingDocsDialogsMock();
});

afterEach(() => {
	drainTestDialogs();
	closeReview();
	for (const n of [...state.messages]) dismiss(n.id);
	for (const doc of [...documents.values()]) {
		if (!doc.binary) doc.model.dispose();
	}
	documents.clear();
	forgetKeptRecord();
	askHandler = () => null;
	chooseHandler = () => null;
	quickPickHandler = () => null;
	quickPickManyHandler = () => null;
	flush();
});

afterAll(() => {
	dialogSuiteActive = false;
	drainTestDialogs();
	closeReview();
	for (const n of [...state.messages]) dismiss(n.id);
	for (const doc of [...documents.values()]) {
		if (!doc.binary) doc.model.dispose();
	}
	documents.clear();
	forgetKeptRecord();
	disconnectForTest();
	setState((s) => {
		s.workspace = origWorkspace;
		s.project = origProject;
		s.settings = structuredClone(origSettings);
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.centerView = "editors";
		s.dirty = {};
	});
	flush();
	restoreGlobals();
});

async function withMockBackend<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: () => Promise<T>,
): Promise<T> {
	const server = Bun.serve({
		port: 0,
		fetch(req, srv) {
			if (srv.upgrade(req)) return undefined;
			return new Response("ok");
		},
		websocket: {
			async message(ws, raw) {
				const call = JSON.parse(String(raw)) as { id: number; method: string; args: unknown[] };
				try {
					const rawResult = await handler(call.method, call.args);
					const result =
						call.method === "settings" && (rawResult === undefined || rawResult === null)
							? { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, problems: [] }
							: rawResult;
					ws.send(JSON.stringify({ id: call.id, result }));
				} catch (err: any) {
					ws.send(JSON.stringify({ id: call.id, error: String(err?.message ?? err) }));
				}
			},
		},
	});
	const savedLoc = (globalThis as any).location;
	(globalThis as any).location = { protocol: "http:", host: `127.0.0.1:${server.port}` };
	try {
		await connect();
		return await fn();
	} finally {
		disconnectForTest();
		server.stop(true);
		(globalThis as any).location = savedLoc;
	}
}

const ROOT = "/ws/proj";
const BASE_PROJECT: Project = {
	configured: true,
	path: `${ROOT}/.ssl-studio/project.toml`,
	name: "Lab Project",
	description: "",
	docs: "docs",
	schema: "schema",
	tests: "tests",
	code: "src",
	plans: "design",
};

function resetViewState(opts?: { readOnly?: boolean; workspaceFile?: string; workspaceFileReadOnly?: boolean }) {
	closeReview();
	for (const n of [...state.messages]) dismiss(n.id);
	for (const doc of [...documents.values()]) {
		if (!doc.binary) doc.model.dispose();
	}
	documents.clear();
	forgetKeptRecord();
	askHandler = () => null;
	chooseHandler = () => null;
	quickPickHandler = () => null;
	setState((s) => {
		s.workspace = {
			root: ROOT,
			name: "proj",
			folders: [{ path: ROOT, name: "proj", primary: true, readOnly: opts?.readOnly ?? false }],
			...(opts?.workspaceFile ? { workspaceFile: opts.workspaceFile } : {}),
		};
		s.project = { ...BASE_PROJECT };
		s.settings = structuredClone(DEFAULT_SETTINGS);
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.centerView = "editors";
		s.dirty = {};
		s.info = { host: "browser", platform: "linux", version: "0.0.0", user: "qa" } as any;
		s.treeVersion = 1;
	});
	flush();
}

beforeEach(() => {
	resetViewState();
});

describe("Red→Green Ratchets (View, Workflows & Contrast: B2, B5-B10, Q2, WCAG AA)", () => {
	test("B2 [CTR-01][REQ-19]: applyApprovalToMarkdown clips Revision History Summary to ADR 0008 MAX_TEXT (100) so checkTables passes", () => {
		const applyApprovalToMarkdown = (viewDocs as any).applyApprovalToMarkdown as
			| ((text: string, input: { approver: string; date: string; version?: string; changeControl?: string; reviewDue?: string; summary: string }) => string)
			| undefined;
		expect(typeof applyApprovalToMarkdown).toBe("function");

		const longSummary =
			"Approved after full IQ/OQ/PQ execution covering SAMPLE_DUE_DATE_OVERRIDE_CHECK and priority escalation workflows across QA and UAT environments.";
		expect(longSummary.length).toBeGreaterThan(120);
		const out = applyApprovalToMarkdown!("---\ntitle: Spec\nstatus: draft\n---\n\n# Spec\n", {
			approver: "QA_APPROVER_WITH_VERY_LONG_IDENTIFIER",
			date: "2026-12-04",
			version: "2.0",
			summary: longSummary,
		});
		expect(checkTables(out)).toEqual([]);
	});

	test("B5 [ERR-02][CTR-06][REQ-16]: editDocFrontMatter rejects read-only paths before mutating an open live buffer", async () => {
		resetViewState({ readOnly: true });
		const docPath = `${ROOT}/docs/specs/rule.md`;
		const key = canonical(docPath);
		const origText = "---\ntitle: Rule\nstatus: draft\n---\n\n# Rule\n";
		const model = createFakeModel(origText, "markdown", makeUri("file", docPath));
		documents.set(key, { path: docPath, model: model as any, language: "markdown", binary: false, eol: "\n" } as any);

		let threw = false;
		try {
			await docsPanel.editDocFrontMatter(docPath, "status", (t) => withFrontMatter(t, "status", "approved"));
		} catch (e: any) {
			threw = /read-only/i.test(String(e?.message ?? e));
		}
		expect(threw).toBe(true);
		// Open live editor buffer MUST remain untouched!
		expect(model.getValue()).toBe(origText);

		// Also verify entry RO guards exist on archiveSpecOrDecision, archiveAllDoneTickets, bulkSetStatus, bulkAddTag, bulkSetRelease, bulkGovernance, bulkArchive
		const src = readSrc("src/view/panels/Docs.tsx");
		for (const fnName of [
			"async function archiveSpecOrDecision",
			"async function archiveAllDoneTickets",
			"const bulkSetStatus = async () =>",
			"const bulkAddTag = async () =>",
			"const bulkSetRelease = async () =>",
			"const bulkGovernance = async () =>",
			"const bulkArchive = async () =>",
		]) {
			const idx = src.indexOf(fnName);
			expect(idx, `${fnName} exists`).toBeGreaterThan(-1);
			const head = src.slice(idx, idx + 340);
			expect(head, `${fnName} guards read-only`).toMatch(/isPrimaryReadOnly\(\)|isPathReadOnly\(/);
		}
	});

	test("B6 [REQ-08][ERR-02]: setActiveTicket needs no writable workspace settings (ADR 0087) and does NOT toast success if saveSetting fails", async () => {
		// Case 1: a folder that is only read -> the ticket is kept outside of it, so it is set there too
		resetViewState({ readOnly: true });
		let rpcCalls = 0;
		await withMockBackend(
			() => {
				rpcCalls++;
				return {};
			},
			async () => {
				await viewDocs.setActiveTicket("LIMS-10");
			},
		);
		expect(rpcCalls).toBe(1);
		// The pin in the title bar shows it: nothing is laid over the work to say so.
		expect(state.mentioned).toContain("Active ticket set to LIMS-10");
		expect(state.messages).toHaveLength(0);
		setState((s) => { s.mentioned = ""; });

		// Case 2: writable workspace, but backend.saveSettings throws -> must NOT fire success toast
		resetViewState({ readOnly: false });
		await withMockBackend(
			(method) => {
				if (method === "saveSettings") throw new Error("Disk full");
				return {};
			},
			async () => {
				await viewDocs.setActiveTicket("LIMS-10");
			},
		);
		expect(state.mentioned).toBe("");
		expect(state.messages.some((n) => n.kind === "error")).toBe(true);
	});

	test("B7 [REQ-19][CTR-07]: generateTestExecutionProtocol does NOT toast 'Created' when start() fails and guards workspace switch", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-42.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-42.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-42",
			title: "Rush rule",
			status: "in progress",
		};
		let pickStep = 0;
		quickPickHandler = async () => {
			pickStep++;
			if (pickStep === 1) return "OQ";
			return "QA";
		};
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc];
				if (method === "read") {
					const p = String(args[0] ?? "");
					if (p === ticketPath) return { binary: false, text: "---\nticket: LIMS-42\n---\n\n# LIMS-42\n" };
					throw new Error("ENOENT");
				}
				if (method === "gitHeadSha") return "abc1234";
				if (method === "gitLog") return [];
				if (method === "create") throw new Error("EACCES permission denied");
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.generateTestExecutionProtocol(ticketPath);
				} finally {
					stop?.();
				}
			},
		);
		expect(state.messages.some((n) => n.text.startsWith("Created "))).toBe(false);

		const src = readSrc("src/view/projectDocs.ts");
		const startIdx = src.indexOf("export async function generateTestExecutionProtocol");
		const endIdx = src.indexOf("export async function openReleaseReadiness");
		const fn = src.slice(startIdx, endIdx);
		expect(fn).toContain("const startRoot = root()");
		expect(fn).toContain("sameWorkspace(startRoot, startWsKey, startEpoch)");
	});

	test("[REQ-12] a decision made of a question answers it, and a question that was dropped stays dropped", async () => {
		const at = `${ROOT}/docs/knowledge/questions/Which-lots.md`;
		const question = (status: string) => `---\nkind: question\nstatus: ${status}\ntitle: Which lots?\n---\n\n# Which lots?\n\nAsked by the lab.\n\n## Answer\n\nAll of them.\n`;
		const promote = async (status: string) => {
			const files: Record<string, string> = { [at]: question(status) };
			const doc: DocFile = { path: at, name: "Which-lots.md", group: "knowledge", kind: "questions", exists: true, title: "Which lots?", status };
			askHandler = async (_prompt, initial) => initial ?? null;
			await withMockBackend(
				(method, args) => {
					const path = String(args[0] ?? "");
					if (method === "docs") return [doc];
					if (method === "read") {
						if (files[path] === undefined) throw new Error("ENOENT");
						return { binary: false, text: files[path], mtime: 1, encoding: "utf-8" };
					}
					if (method === "create" || method === "write") {
						files[path] = String(args[1] ?? "");
						return { mtime: 2 };
					}
					return null;
				},
				async () => {
					const { createRoot } = await import("solid-js");
					let stop: (() => void) | undefined;
					createRoot((dispose) => {
						stop = dispose;
						useProject();
					});
					await new Promise((r) => setTimeout(r, 220));
					try {
						await viewDocs.promoteQuestionToDecision(at);
					} finally {
						stop?.();
					}
				},
			);
			const decision = Object.keys(files).find((path) => path.includes("/decisions/"));
			expect(files[decision!]).toContain("## Decision\n\nAll of them.");
			const text = documents.get(at)?.model.getValue() ?? files[at]!;
			// The next one begins with nothing open.
			for (const path of [at, decision!]) documents.delete(path);
			return text;
		};
		const answered = await promote("open");
		expect(answered).toContain("status: answered");
		expect(answered).toMatch(/^answered: \d{4}-\d\d-\d\d$/m);
		expect(await promote("dropped")).toContain("status: dropped");
	});

	test("[REQ-12] a decision goes beside those the project numbers itself, and in their form", async () => {
		const last = `${ROOT}/docs/adr/0007-two-sign.md`;
		const at = `${ROOT}/docs/knowledge/questions/Which-lots.md`;
		const files: Record<string, string> = {
			[last]: "# 7. Two sign\n\n2026-09-01\n\n## Why\n\nOne was not enough.\n\n## What was decided\n\nTwo.\n",
			[at]: "---\nkind: question\nstatus: open\ntitle: Which lots?\n---\n\n# Which lots?\n\n## Answer\n\nAll of them.\n",
		};
		const listed: DocFile[] = [
			{ path: last, name: "adr/0007-two-sign.md", group: "docs", exists: true, title: "7. Two sign" },
			{ path: at, name: "Which-lots.md", group: "knowledge", kind: "questions", exists: true, title: "Which lots?", status: "open" },
		];
		await withMockBackend(
			(method, args) => {
				const path = String(args[0] ?? "");
				if (method === "docs") return listed;
				if (method === "read") {
					if (files[path] === undefined) throw new Error("ENOENT");
					return { binary: false, text: files[path], mtime: 1, encoding: "utf-8" };
				}
				if (method === "create" || method === "write") {
					files[path] = String(args[1] ?? "");
					return { mtime: 2 };
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					askHandler = () => "Three sign";
					await viewDocs.newKnowledge("decisions");
					const made = `${ROOT}/docs/adr/0008-three-sign.md`;
					expect(files[made]).toMatch(/^# 8\. Three sign\n\n\d{4}-\d\d-\d\d\n\n## Why\n\n## What was decided\n$/);
					listed.push({ path: made, name: "adr/0008-three-sign.md", group: "docs", exists: true, title: "8. Three sign" });
					askHandler = () => "All lots";
					await viewDocs.promoteQuestionToDecision(at);
					expect(files[`${ROOT}/docs/adr/0009-all-lots.md`]).toMatch(/^# 9\. All lots\n\n\d{4}-\d\d-\d\d\n\n## Why\n\nPromoted from \[\[Which-lots\]\]\.\n\n## What was decided\n\nAll of them\.\n$/);
					askHandler = () => "No lots";
					await viewDocs.promoteToKnowledge("decisions", { body: "Said so." });
					// The list does not have the ninth yet: the file is there, and is not written over.
					expect(Object.keys(files).filter((path) => path.includes("/knowledge/decisions/"))).toEqual([]);
					// With the cursor in a script and nothing selected, only "about this code" names the line.
					const script = `${ROOT}/src/A.ssl`;
					const { editors } = await import("../src/view/editor/EditorGroup");
					const asked: string[] = [];
					askHandler = (prompt) => (asked.push(prompt), null);
					setState((s) => { s.groups = [{ tabs: [script], active: script }]; s.activeGroup = 0; });
					await new Promise((r) => setTimeout(r, 0));
					editors[0] = { hasTextFocus: () => true, getModel: () => ({ getLanguageId: () => "ssl" }), getSelection: () => ({ isEmpty: () => true }), getPosition: () => ({ lineNumber: 3 }) } as unknown as (typeof editors)[number];
					await viewDocs.newKnowledge("decisions");
					await viewDocs.newKnowledge("decisions", { allowEmptySelection: true });
					delete editors[0];
					expect(asked).toEqual(["The decision, in a few words", "The decision, in a few words (about line 3 of A.ssl)"]);
				} finally {
					setState((s) => { s.groups = [{ tabs: [], active: null }]; });
					stop?.();
				}
			},
		);
		for (const path of Object.keys(files)) documents.delete(path);
	});

	test("B8 [REQ-07][ERR-03]: closeoutTicket aborts cleanly without writing STATE.md or clearing activeTicket when setStatus fails", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-99.md`;
		const statePath = `${ROOT}/docs/STATE.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-99.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-99",
			title: "Unclosed YAML ticket",
			status: "in progress",
		};
		setState((s) => {
			s.settings = { ...s.settings, activeTicket: "LIMS-99" };
		});
		const writes: string[] = [];
		chooseHandler = async () => "Mark done & record in STATE.md";
		askHandler = async (_p, initial) => initial ?? "LIMS-99: done";

		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc];
				if (method === "read") {
					const p = String(args[0] ?? "");
					// Unclosed frontmatter causes withFrontMatter -> null so setStatus fails!
					if (p === ticketPath) return { binary: false, text: "---\nticket: LIMS-99\nstatus: in progress\n\n# Unclosed\n" };
					if (p === statePath) return { binary: false, text: "# Project State\n\n## Completed\n\n" };
					throw new Error("ENOENT");
				}
				if (method === "write" || method === "create") {
					writes.push(`${method}:${String(args[0])}`);
					return null;
				}
				if (method === "saveSettings") {
					writes.push("saveSettings");
					return state.settings;
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.closeoutTicket(ticketPath, "LIMS-99");
				} finally {
					stop?.();
				}
			},
		);

		expect(writes).toEqual([]);
		expect(state.settings.activeTicket).toBe("LIMS-99");
		// Non-tautological check: confirm setStatus actually ran and reported the YAML refusal!
		expect(state.messages.some((n) => n.kind === "error" && /not closed/i.test(n.text))).toBe(true);
		expect(state.messages.some((n) => n.text.startsWith("Closed out "))).toBe(false);
	});

	test("B9 [CTR-06][CTR-07][ERR-02]: saveExportFile, saveDocxExport, importLegacyDoc, and importDocxDrop enforce early RO & startRoot guards", () => {
		const src = readSrc("src/view/projectDocs.ts");

		const saveExport = src.slice(src.indexOf("async function saveExportFile("), src.indexOf("async function rasterizeVectorAndWebpImagesForDocx("));
		expect(saveExport).toContain("isPathReadOnly(dest)");
		expect(saveExport.indexOf("isPathReadOnly(dest)")).toBeLessThan(saveExport.indexOf("await fileExists(dest)"));

		const saveDocx = src.slice(src.indexOf("async function saveDocxExport("), src.indexOf("function printHtmlDocument("));
		expect(saveDocx).toContain("const startRoot = state.workspace.root");
		expect(saveDocx).toContain("isPathReadOnly(dest)");
		expect(saveDocx.indexOf("isPathReadOnly(dest)")).toBeLessThan(saveDocx.indexOf("Overwrite file"));
		expect(saveDocx).toMatch(/sameWorkspace\(startRoot,|state\.workspace\.root !== startRoot/);

		const impLegacy = src.slice(src.indexOf("export async function importLegacyDoc("), src.indexOf("export async function importDocxDrop("));
		expect(impLegacy).toContain("const startRoot = root()");
		expect(impLegacy).toContain("sameWorkspace(startRoot, startWsKey, startEpoch)");

		const impDrop = src.slice(src.indexOf("export async function importDocxDrop("), src.indexOf("export async function onboardBrownfieldWorkspace("));
		expect(impDrop).toContain("const startRoot = root()");
		expect(impDrop).toMatch(/sameWorkspace\(startRoot,|root\(\) !== startRoot/);
	});

	test("B10 [ERR-11][CTR-10]: Docs.tsx uses .docs-truncation-bar matching style.css", () => {
		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		const cssSrc = readSrc("src/view/style.css");
		expect(docsSrc).toContain("docs-truncation-bar");
		expect(docsSrc).not.toContain("docs-truncated-bar");
		expect(cssSrc).toContain(".docs-truncation-bar");
	});

	test("Q2 [ERR-02][REQ-08][REQ-20][REQ-21]: Docs.tsx keeps Release Readiness accessible in RO Primary and gates Set active ticket via isWorkspaceSettingsReadOnly", () => {
		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		expect(docsSrc).toContain("isWorkspaceSettingsReadOnly");
		// Read-only Primary must still expose Release Readiness in Docs panel header
		const headerStart = docsSrc.indexOf('<div class="panel-title">');
		const headerEnd = docsSrc.indexOf('<Show when={state.project?.description}>');
		const header = docsSrc.slice(headerStart, headerEnd);
		expect(header).toContain("openReleaseReadiness()");
		expect(header).toContain("buildDocsHeaderMenuItems()");
		// Both writable menu (buildDocsHeaderMenuItems) and RO Primary fallback menu expose openReleaseReadiness()
		expect(docsSrc.slice(docsSrc.indexOf("export function buildDocsHeaderMenuItems("), headerEnd).match(/openReleaseReadiness\(\)/g)?.length).toBeGreaterThanOrEqual(2);
	});

	test("WCAG AA 27-theme contrast [REQ-02][REQ-03][REQ-04]: Docs badges, archived pill, tone-off labels, and project-file-meta pass >= 4.5:1 across all 27 themes", () => {
		const css = readSrc("src/view/style.css");

		// Verify fixed CSS rules remove sub-AA opacity reductions, muted-on-muted archived badge, and .tree-row .meta specificity override (C2-P2-1)
		const archIdx = css.indexOf(".tree-row .meta.doc-archived-badge,");
		expect(archIdx, ".tree-row .meta.doc-archived-badge beats .tree-row .meta (0,2,0)").toBeGreaterThan(-1);
		const archRule = css.slice(archIdx, css.indexOf("}", archIdx) + 1);
		expect(archRule).toContain(".doc-archived-badge {");
		expect(archRule).toContain("color: var(--fg)");
		expect(archRule).toContain("background: color-mix(in srgb, var(--muted) 14%, var(--side-bg))");

		const rowMetaRule = css.slice(css.indexOf(".doc-row .project-file-meta {"), css.indexOf("}", css.indexOf(".doc-row .project-file-meta {")) + 1);
		expect(rowMetaRule).not.toContain("opacity:");

		const rowOffRule = css.slice(css.indexOf(".doc-row .doc-status.tone-off {"), css.indexOf("}", css.indexOf(".doc-row .doc-status.tone-off {")) + 1);
		expect(rowOffRule).not.toContain("opacity:");

		const qpOffRule = css.slice(css.indexOf(".quickpick .doc-status.tone-off {"), css.indexOf("}", css.indexOf(".quickpick .doc-status.tone-off {")) + 1);
		expect(qpOffRule).not.toContain("opacity:");

		const baseOffRule = css.slice(css.indexOf("\n.doc-status.tone-off {"), css.indexOf("}", css.indexOf("\n.doc-status.tone-off {")) + 1);
		expect(baseOffRule).not.toContain("opacity:");

		// D2: .group-head .folder must not drop below WCAG AA 4.5:1 via sub-AA opacity
		const folderRule = css.slice(css.indexOf(".group-head .folder {"), css.indexOf("}", css.indexOf(".group-head .folder {")) + 1);
		expect(folderRule).not.toContain("opacity:");

		// C2-D11 & C2-P2-1: .tree-row .meta.doc-release-pill outranks .tree-row .meta (0,2,0), uses opaque tinted --side-bg + --accent, and Docs.tsx sets no conflicting inline style
		const pillIdx = css.indexOf(".tree-row .meta.doc-release-pill,");
		expect(pillIdx, ".tree-row .meta.doc-release-pill beats .tree-row .meta (0,2,0)").toBeGreaterThan(-1);
		const pillRule = css.slice(pillIdx, css.indexOf("}", pillIdx) + 1);
		expect(pillRule).toContain("\n.doc-release-pill {");
		expect(pillRule).toContain("color: var(--accent)");
		expect(pillRule).toContain("var(--side-bg)");
		expect(pillRule).not.toContain("transparent");
		const docsTsx = readSrc("src/view/panels/Docs.tsx");
		const pillTagIdx = docsTsx.indexOf('class="meta doc-release-pill"');
		expect(pillTagIdx).toBeGreaterThan(-1);
		expect(docsTsx.slice(pillTagIdx, docsTsx.indexOf(">", pillTagIdx) + 1)).not.toContain("style=");

		const parseHex = (h: string): [number, number, number] => {
			const s = h.replace("#", "");
			const full = s.length === 3 ? s.split("").map((c) => c + c).join("") : s.slice(0, 6);
			return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
		};
		const toHex = ([r, g, b]: [number, number, number]) =>
			"#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
		const mix = (fg: string, pct: number, bg: string) => {
			const a = parseHex(fg), b = parseHex(bg), p = pct / 100;
			return toHex([a[0] * p + b[0] * (1 - p), a[1] * p + b[1] * (1 - p), a[2] * p + b[2] * (1 - p)]);
		};

		const themes = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio })),
			...(
				[
					["Classic Dark", darkTheme, "#7fc98f", "#d4a652", "#ff647e", "#6eb4ff", "#9aa0a6"],
					["Classic Light", lightTheme, "#267238", "#9a6700", "#be2841", "#0969da", "#5a6069"],
				] as const
			).map(([name, t, ok, warn, err, info, muted]) => {
				const c = t.colors as Record<string, string>;
				return {
					name,
					s: {
						sideBg: c["sideBar.background"]!,
						bg: c["editor.background"]!,
						fg: c["sideBar.foreground"]!,
						strongFg: c["tab.activeForeground"]!,
						muted: c["descriptionForeground"] ?? muted,
						accent: c["focusBorder"]!,
						ok: c["testing.iconPassed"] ?? ok,
						warning: c["editorWarning.foreground"] ?? warn,
						error: c["editorError.foreground"] ?? err,
						info: c["editorInfo.foreground"] ?? info,
						selected: c["list.activeSelectionBackground"]!,
					},
				};
			}),
		];
		expect(themes).toHaveLength(27);

		for (const { name, s } of themes) {
			expect(contrast(s.accent, mix(s.accent, 10, s.sideBg)), `${name} .docs-tag-active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, mix(s.accent, 8, s.sideBg)), `${name} .doc-release-pill (opaque across normal/selected/active)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, s.selected), `${name} .doc-status.tone-active on --selected`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, mix(s.accent, 8, s.sideBg)), `${name} .doc-status.tone-active on .active-ticket`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.ok, s.selected), `${name} .doc-status.tone-done on --selected`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.selected), `${name} .doc-status.tone-off on --selected`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mix(s.muted, 14, s.selected)), `${name} .doc-archived-badge on --selected`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mix(s.muted, 14, s.sideBg)), `${name} .doc-archived-badge`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.ok, s.sideBg), `${name} .doc-status.tone-done`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, s.sideBg), `${name} .doc-status.tone-active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.sideBg), `${name} .doc-status.tone-off`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mix(s.warning, 10, s.sideBg)), `${name} .docs-truncation-bar`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, s.bg), `${name} .docs-stale-btn`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mix(s.accent, 10, s.sideBg)), `${name} .docs-bulk-bar`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mix(s.accent, 8, s.sideBg)), `${name} .doc-row.active-ticket`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, s.selected), `${name} .docs-work-sort button.on`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.sideBg), `${name} .project-file-meta`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, mix(s.fg, 5, s.sideBg)), `${name} .group-head .folder`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(mix(s.muted, 75, s.sideBg), s.sideBg), `${name} narrow tone-off dot`).toBeGreaterThanOrEqual(BOUNDARY);
		}
	});

	test("D1 [REQ-02][REQ-06][CTR-10]: narrow @container docs hides .doc-archived-badge and .doc-release-pill so archived ticket labels never crush to 0px", () => {
		const css = readSrc("src/view/style.css");
		const start = css.indexOf("@container docs (max-width: 29.2em)");
		expect(start).toBeGreaterThan(-1);
		const block = css.slice(start, css.indexOf("\n}", start) + 2);
		expect(block).toContain(".doc-archived-badge");
		expect(block).toContain(".doc-release-pill");
		expect(block).toMatch(/\.doc-archived-badge[\s\S]*?display:\s*none;/);
		expect(block).toMatch(/\.doc-release-pill[\s\S]*?display:\s*none;/);
	});

	test("D3 [ERR-02][CTR-06][REQ-20][REQ-21]: RO Primary aborts docx exports early with zero prompts/RPCs and gates commands.ts + MarkdownInspector.tsx", async () => {
		resetViewState({ readOnly: true });
		const ticketPath = `${ROOT}/docs/tickets/LIMS-40.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-40.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-40",
			title: "RO Export Test",
			status: "open",
		};
		let promptCalls = 0;
		let exportRpcCalls = 0;
		let readCalls = 0;
		askHandler = async () => {
			promptCalls++;
			return "docs/exports/out.docx";
		};
		quickPickHandler = async () => {
			promptCalls++;
			return "docx";
		};

		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc];
				if (method === "read" && String(args[0]) === ticketPath) {
					readCalls++;
					return { binary: false, text: "---\nticket: LIMS-40\ntitle: RO Export Test\n---\n\n# LIMS-40\n" };
				}
				exportRpcCalls++;
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					exportRpcCalls = 0;
					readCalls = 0;
					await viewDocs.exportDocAs(ticketPath, "docx");
					await viewDocs.exportTicketPacket(ticketPath, "LIMS-40", "docx");
					await viewDocs.exportDeploymentManifest(ticketPath, "LIMS-40", "docx");
					await viewDocs.exportReleaseBundle("docx");
					await viewDocs.exportRtm("docx");
				} finally {
					stop?.();
				}
			},
		);

		expect(promptCalls).toBe(0);
		expect(readCalls).toBe(0);
		expect(exportRpcCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

	});

	test("D5 [CTR-07][STATE-02]: openReleaseReadiness, exportReleaseBundle, exportRtm, and saveExportFile abort cleanly if workspace root switches mid-prompt", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-60.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-60.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-60",
			title: "Switch Root Guard",
			status: "open",
			release: "R2026.12",
		};
		let switched = false;
		let quickPickCalls = 0;
		quickPickHandler = async () => {
			quickPickCalls++;
			if (!switched) {
				switched = true;
				setState((s) => {
					s.workspace = {
						root: "/ws/switched",
						name: "switched",
						folders: [{ path: "/ws/switched", name: "switched", primary: true }],
					};
				});
				flush();
				return "R2026.12";
			}
			return { kind: "open", path: ticketPath };
		};
		let staleRead = false;
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc];
				if (method === "gitHeadSha") return "abc1234";
				if (method === "read" && String(args[0]) === ticketPath) {
					staleRead = true;
					return { binary: false, text: "# Stale\n" };
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.openReleaseReadiness();
				} finally {
					stop?.();
				}
			},
		);
		expect(quickPickCalls).toBe(1);
		expect(staleRead).toBe(false);

		// Also verify startRoot guards in saveExportFile, exportReleaseBundle, exportRtm, openReleaseReadiness
		const pdSrc = readSrc("src/view/projectDocs.ts");
		for (const [startNeedle, endNeedle] of [
			["async function saveExportFile(", "async function rasterizeVectorAndWebpImagesForDocx("],
			["export async function exportReleaseBundle(", "export async function exportRtm("],
			["export async function exportRtm(", "async function syncImportedBuffer("],
			["export async function openReleaseReadiness(", "export async function cloneTicket("],
		] as const) {
			const s = pdSrc.indexOf(startNeedle);
			const e = pdSrc.indexOf(endNeedle, s);
			expect(s, `${startNeedle} exists`).toBeGreaterThan(-1);
			expect(e, `${endNeedle} exists`).toBeGreaterThan(s);
			const fn = pdSrc.slice(s, e);
			expect(fn, `${startNeedle} captures startRoot`).toContain("startRoot");
			expect(fn, `${startNeedle} guards workspace switch`).toMatch(/sameWorkspace\(startRoot,|root(?:\(\))? !== startRoot/);
		}
	});

	test("D7 [ERR-02][CTR-06][REQ-20][REQ-21]: MarkdownInspector hides WORK FOR ticket More menu under desktop + RO Primary so no empty floating popover renders", () => {
		const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");
		const menuIdx = inspSrc.indexOf('class="md-insp-work-menu"');
		expect(menuIdx).toBeGreaterThan(-1);
		// Must be wrapped in `<Show when={!isPrimaryReadOnly() || !inApp}>` immediately before `<Menu ... class="md-insp-work-menu"`
		const before = inspSrc.slice(Math.max(0, menuIdx - 220), menuIdx);
		expect(before).toContain("<Show when={!isPrimaryReadOnly() || !inApp}>");
		// Verify closing </Show> follows </Menu>
		const closeMenu = inspSrc.indexOf("</Menu>", menuIdx);
		expect(closeMenu).toBeGreaterThan(-1);
		expect(inspSrc.slice(closeMenu, closeMenu + 80)).toContain("</Show>");
	});

	test("D8 [CTR-07][STATE-02]: exportDocAs and Command Palette ticket export pickers abort cleanly if workspace switches mid-async", async () => {
		const docPath = `${ROOT}/docs/specs/turnaround.md`;
		let askCalls = 0;
		let exportDocxCalls = 0;
		askHandler = async () => {
			askCalls++;
			return "docs/exports/turnaround.docx";
		};
		await withMockBackend(
			(method, args) => {
				if (method === "read" && String(args[0]) === docPath) {
					// Simulate workspace switch while exportDocAs awaits current(path)
					setState((s) => {
						s.workspace = {
							root: "/ws/switched-b",
							name: "switched-b",
							folders: [{ path: "/ws/switched-b", name: "switched-b", primary: true }],
						};
					});
					flush();
					return { binary: false, text: "---\ntitle: Turnaround\n---\n\n# Turnaround\n" };
				}
				if (method === "exportDocx") {
					exportDocxCalls++;
					return { path: "/ws/switched-b/docs/exports/turnaround.docx" };
				}
				return null;
			},
			async () => {
				await viewDocs.exportDocAs(docPath, "docx");
			},
		);
		expect(state.workspace?.root).toBe("/ws/switched-b");
		expect(askCalls).toBe(0);
		expect(exportDocxCalls).toBe(0);

		// Verify exportDocAs and commands.ts export pickers guard startRoot across awaits
		const pdSrc = readSrc("src/view/projectDocs.ts");
		const expDoc = pdSrc.slice(
			pdSrc.indexOf("export async function exportDocAs("),
			pdSrc.indexOf("export async function exportTicketPacket("),
		);
		expect(expDoc).toContain("startRoot");
		expect(expDoc).toContain("sameWorkspace(startRoot, startWsKey, startEpoch)");

		const cmdSrc = readSrc("src/view/commands.ts");
		for (const [idNeedle, nextNeedle] of [
			['id: "export-ticket-packet"', 'id: "export-deployment-manifest"'],
			['id: "export-deployment-manifest"', 'id: "closeout-ticket"'],
		] as const) {
			const s = cmdSrc.indexOf(idNeedle);
			const e = cmdSrc.indexOf(nextNeedle, s);
			expect(s).toBeGreaterThan(-1);
			expect(e).toBeGreaterThan(s);
			const block = cmdSrc.slice(s, e);
			expect(block, `${idNeedle} captures startRoot`).toContain("startRoot");
			expect(block, `${idNeedle} checks root !== startRoot`).toContain("!== startRoot");
		}
	});

	test("D9 [CTR-07][STATE-02]: exportReleaseBundle ('both') aborts notes export if workspace switches during bundle save prompt", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-91.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-91.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-91",
			title: "Release Switch Guard",
			status: "done",
			release: "R1",
		};
		let saveAskCalls = 0;
		let exportDocxCalls = 0;
		askHandler = async (prompt) => {
			if (/Release name/i.test(prompt)) return "R1";
			saveAskCalls++;
			if (saveAskCalls === 1) {
				// Switch workspace while the first ('bundle') Word save prompt is open
				setState((s) => {
					s.workspace = {
						root: "/ws/switched-c",
						name: "switched-c",
						folders: [{ path: "/ws/switched-c", name: "switched-c", primary: true }],
					};
				});
				flush();
				return "docs/exports/r1-release-bundle.docx";
			}
			return "docs/exports/r1-release-notes.docx";
		};
		quickPickHandler = async () => "both";

		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc];
				if (method === "gitTags") return [];
				if (method === "gitHeadSha") return "deadbeef";
				if (method === "manifest") return [];
				if (method === "read" && String(args[0]) === ticketPath) {
					return { binary: false, text: "---\nticket: LIMS-91\ntitle: Release Switch Guard\nstatus: done\nrelease: R1\n---\n\n# LIMS-91\n" };
				}
				if (method === "stat") throw new Error("ENOENT");
				if (method === "exportDocx") {
					exportDocxCalls++;
					return { path: String((args[0] as any)?.path ?? "") };
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.exportReleaseBundle("docx", { release: "R1", tickets: [ticketDoc] });
				} finally {
					stop?.();
				}
			},
		);

		// First prompt ('bundle') aborted on root switch; second ('notes') MUST NOT prompt or export into switched-c!
		expect(saveAskCalls).toBe(1);
		expect(exportDocxCalls).toBe(0);
	});

	test("[REQ-04] a new script goes beside the open one, or into the code folder, with the house banner in it", async () => {
		const { newCodeFile } = await import("../src/view/project");
		const files: Record<string, string> = {};
		const asked: string[] = [];
		let name = "LotRollback";
		askHandler = async (message) => (asked.push(message), name);
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "write") return (files[path] = String(args[1])), { mtime: 1 };
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "list") return path === "src" ? [{ name: "Reagents", path: `${ROOT}/src/Reagents`, kind: "dir", size: 0 }] : [];
				return null;
			},
			async () => {
				setState((s) => { s.groups = [{ tabs: [], active: null } as any]; s.activeGroup = 0; });
				flush();
				name = "Reagents/LotRules";
				expect((await newCodeFile("script"))?.path).toBe(`${ROOT}/src/Reagents/LotRules.ssl`);
				setState((s) => { s.groups = [{ tabs: [`${ROOT}/src/Reagents/LotRules.ssl`], active: `${ROOT}/src/Reagents/LotRules.ssl` } as any]; s.activeGroup = 0; });
				flush();
				name = "ExpiringLots";
				await newCodeFile("datasource");
				name = "Lot.ssl";
				const made = await newCodeFile("class");
				expect(asked).toEqual([
					"Name of the new script in src/, or Category.Name",
					"Name of the new data source in src/Reagents/, or Category.Name",
					"Name of the new class in src/Reagents/, or Category.Name",
				]);
				expect(Object.keys(files)).toEqual(["src/Reagents/LotRules.ssl", "src/Reagents/ExpiringLots.ds", "src/Reagents/Lot.ssl"]);
				expect(files["src/Reagents/LotRules.ssl"]).toStartWith("/*****");
				expect(files["src/Reagents/LotRules.ssl"]).not.toContain("$");
				expect(files["src/Reagents/ExpiringLots.ds"]).toContain("DS Type...... : STARLIMS");
				expect(files["src/Reagents/Lot.ssl"]).toStartWith(":CLASS Lot;");
				expect(made!.body).toContain("${2:sField}");
				// An ending of the other kind is refused, and says which command makes that.
				for (const [kind, typed, command] of [["datasource", "LotsSoon.ssl", "New script…"], ["script", "Late.ds", "New data source…"], ["class", "Late.DS", "New data source…"]] as const) {
					name = typed;
					expect(await newCodeFile(kind)).toBeNull();
					expect(state.messages.at(-1)!.text).toContain(command);
				}
				name = "Late.ds";
				expect((await newCodeFile("datasource"))?.path).toBe(`${ROOT}/src/Reagents/Late.ds`);
				expect(Object.keys(files)).toHaveLength(4);
				// Named as code calls it: the category is a folder, the one that is there whatever its capitals.
				name = "reagents.LotCount";
				expect((await newCodeFile("script"))?.path).toBe(`${ROOT}/src/Reagents/LotCount.ssl`);
				name = "Orders.Close.ssl";
				expect((await newCodeFile("script"))?.path).toBe(`${ROOT}/src/Orders/Close.ssl`);
				// Also from a test script, which stands in no category.
				setState((s) => { s.groups = [{ tabs: [`${ROOT}/tests/LotTests.ssl`], active: `${ROOT}/tests/LotTests.ssl` } as any]; s.activeGroup = 0; });
				flush();
				name = "Orders.Reopen";
				expect((await newCodeFile("script"))?.path).toBe(`${ROOT}/src/Orders/Reopen.ssl`);
			},
		);
	});

	test("[REQ-13] a file layout is not made from the name of a script", async () => {
		askHandler = async () => "LotRollbackTests.ssl";
		const calls: string[] = [];
		await withMockBackend(
			(method) => (calls.push(method), null),
			async () => {
				expect(await viewDocs.newSchema("files")).toBe(false);
			},
		);
		expect(calls).not.toContain("create");
		expect(state.messages.at(-1)?.text).toContain("“New script…” makes one");
	});

	test("[REQ-09] of several exports the one that has just come is offered first, and of those of one checkout the later name", async () => {
		const came: Record<string, number> = { "_inbox/~$jira-export.csv": 95, "_inbox/jira-export.csv": 10, "_inbox/jira-export-0608.csv": 10, "_inbox/jira-export-0610.csv": 90, "notes/prices.csv": 99 };
		let offered: string[] = [];
		quickPickHandler = (options: any) => ((offered = options.items.map((item: any) => item.label)), null);
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "files") return Object.keys(came).map((each) => `${ROOT}/${each}`);
				if (method === "read" && path in came) return { path: args[0], binary: false, text: "Issue key,Summary\n", mtime: came[path]! * 60_000 };
				if (method === "docs") return [];
				return null;
			},
			() => viewDocs.importTickets(),
		);
		expect(offered).toEqual(["jira-export-0610.csv", "jira-export-0608.csv", "jira-export.csv", "prices.csv", "Another file…"]);
	});

	test("[REQ-09] an imported ticket that says nothing of when it is done has no task that nobody asked for", async () => {
		const files: Record<string, string> = {
			"export.csv": 'Issue key,Summary,Status,Description\nEPIC-1,The whole of it,To Do,Bring it in.\nEPIC-2,A part,To Do,"Do it.\n\nh3. Acceptance criteria\n* It is there"\n',
		};
		askHandler = async () => `${ROOT}/export.csv`;
		chooseHandler = async (_message, choices) => choices!.find((c: any) => /folder/.test(String(c))) ?? choices![0];
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "docs") return [];
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "write") return ((files[path] = String(args[1])), { mtime: 1 });
				return null;
			},
			async () => {
				await viewDocs.importTickets();
			},
		);
		const text = (key: string) => Object.entries(files).find(([path]) => path.endsWith(`${key}.md`))![1];
		// It counted as 0 of 1 done, and went to the agent as something the epic asks.
		expect(text("EPIC-1")).toContain("## What done looks like\n\n## Notes");
		expect(text("EPIC-1")).not.toContain("- [ ]");
		expect(text("EPIC-2")).toContain("## What done looks like\n\n- [ ] It is there\n\n## Notes");
	});

	test("[REQ-09] the day an imported ticket is due stands in its front matter", async () => {
		const files: Record<string, string> = { "export.csv": "Issue key,Summary,Status,Priority,Due date\nGN-1,Read the gauge,To Do,High,21/Dec/26 12:00 AM\nGN-2,Read the well,To Do,High,\n" };
		askHandler = async () => `${ROOT}/export.csv`;
		chooseHandler = async (_message, choices) => choices![0];
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "docs") return [];
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "write") return ((files[path] = String(args[1])), { mtime: 1 });
				return null;
			},
			() => viewDocs.importTickets(),
		);
		const text = (key: string) => Object.entries(files).find(([path]) => path.endsWith(`${key}.md`))![1];
		expect(text("GN-1")).toContain("\npriority: High\ndue: 2026-12-21\n");
		expect(text("GN-2")).not.toContain("due:");
		expect(state.messages.at(-1)?.text).not.toContain("Not taken in");
	});

	test("[REQ-09] a ticket that is here is not changed by an import until its difference was shown and taken", async () => {
		const { closeReview, currentReviewSync } = await import("../src/view/editor/Review");
		const text = (key: string, status: string, asked = "Asked.") => `---\nticket: ${key}\ntitle: ${key}\nstatus: ${status}\n---\n\n# ${key}: ${key}\n\n## What is asked\n\n${asked}\n`;
		const files: Record<string, string> = {
			"docs/tickets/LIMS-1.md": text("LIMS-1", "To Do"),
			"docs/tickets/LIMS-2.md": text("LIMS-2", "done"),
			"docs/tickets/LIMS-3.md": text("LIMS-3", "To Do", "Asked otherwise."),
			"export.csv": "Issue key,Summary,Status,Description\nLIMS-1,LIMS-1,To Do,Asked.\nLIMS-2,LIMS-2,To Do,Asked.\nLIMS-3,LIMS-3,To Do,Asked.\n",
		};
		const writes: string[] = [];
		const lists: string[][] = [];
		const asked: string[] = [];
		askHandler = async () => `${ROOT}/export.csv`;
		chooseHandler = async (message) => (asked.push(message), null);
		quickPickHandler = async (options) => {
			lists.push(options.items.map((item: any) => `${item.label} | ${item.description}`));
			// The first of them, once; then the list is left.
			return lists.length === 1 ? options.items[0].value : null;
		};
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "docs") return ["LIMS-1", "LIMS-2", "LIMS-3"].map((ticket) => releaseTicket(ticket));
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "write") {
					writes.push(path);
					files[path] = String(args[1]);
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				// The box the user was in before: the review has to take the keyboard from it, or its Esc is not heard.
				const before = Object.getOwnPropertyDescriptor(document, "activeElement");
				let blurred = 0;
				Object.defineProperty(document, "activeElement", { configurable: true, value: { blur: () => blurred++ } });
				try {
					await viewDocs.importTickets();
				} finally {
					if (before) Object.defineProperty(document, "activeElement", before);
					else delete (document as any).activeElement;
				}
				expect(blurred).toBe(1);
				expect(asked).toEqual([]);
				expect(lists).toEqual([["LIMS-3: LIMS-3 | description", "LIMS-2: LIMS-2 | status: done → To Do", "Keep mine for all 2 | Not asked about again until the export says something new of them"]]);
				expect(writes).toEqual([]);
				const review = currentReviewSync()!;
				expect([review.acceptLabel, review.rejectLabel, review.original]).toEqual(["Take", "Keep mine", files["docs/tickets/LIMS-3.md"]!]);
				await review.onAccept(review.proposed);
				await new Promise((r) => setTimeout(r, 50));
				expect(writes).toEqual(["docs/tickets/LIMS-3.md"]);
				expect(files["docs/tickets/LIMS-3.md"]).toBe(text("LIMS-3", "To Do"));
				expect(lists[1]).toEqual(["LIMS-2: LIMS-2 | status: done → To Do"]);
				expect(files["docs/tickets/LIMS-2.md"]).toContain("status: done");
				expect(state.messages.at(-1)?.text).toBe("3 tickets: 1 updated, 1 as they were, 1 kept as yours, where the export differs.");
				closeReview();
			},
		);
	});

	test("[REQ-09] an export is chosen from the files there are, and what was kept as ours is not asked about until it changes there", async () => {
		const text = (key: string, status: string) => `---\nticket: ${key}\ntitle: ${key}\nstatus: ${status}\n---\n\n# ${key}: ${key}\n\n## What is asked\n\nAsked.\n`;
		const row = (status: string) => `Issue key,Summary,Status,Description\nKEEP-1,KEEP-1,${status},Asked.\nKEEP-2,KEEP-2,${status},Asked.\n`;
		const files: Record<string, string> = {
			"docs/tickets/KEEP-1.md": text("KEEP-1", "Done"),
			"docs/tickets/KEEP-2.md": text("KEEP-2", "Done"),
			"_inbox/jira-export.csv": row("To Do"),
		};
		const titles: string[] = [];
		const offered: string[][] = [];
		askHandler = async () => {
			throw new Error("no path is asked for");
		};
		quickPickHandler = async (options) => {
			titles.push(options.title);
			offered.push(options.items.map((item: any) => item.label));
			return options.title === "Import tickets" ? options.items[0].value : options.items.find((item: any) => item.label.startsWith("Keep mine")).value;
		};
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "docs") return ["KEEP-1", "KEEP-2"].map((key) => releaseTicket(key));
				if (method === "files") return [`${ROOT}/data/values.csv`, `${ROOT}/_inbox/jira-export.csv`, `${ROOT}/src/A.ssl`];
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "write") return ((files[path] = String(args[1])), { mtime: 1 });
				return null;
			},
			async () => {
				await viewDocs.importTickets();
				expect(offered[0]).toEqual(["jira-export.csv", "values.csv", "Another file…"]);
				expect(titles).toEqual(["Import tickets", "2 tickets here differ from the export"]);
				expect(files["docs/tickets/KEEP-1.md"]).toContain("status: Done");
				titles.length = 0;
				await viewDocs.importTickets(`${ROOT}/_inbox/jira-export.csv`);
				// The same export again: there is nothing to settle, and the finished work stays finished.
				expect(titles).toEqual([]);
				expect(state.messages.at(-1)?.text).toBe("2 tickets: 2 changed only here.");
				files["_inbox/jira-export.csv"] = row("In Progress");
				await viewDocs.importTickets(`${ROOT}/_inbox/jira-export.csv`);
				expect(titles).toEqual(["2 tickets here differ from the export"]);
			},
		);
	});

	test("[REQ-09] of a newer export only what it changed is listed; tickets changed only here are one quiet line, and one changed on both sides is said with both", async () => {
		const { closeReview, currentReviewSync } = await import("../src/view/editor/Review");
		const keys = ["OWN-1", "OWN-2", "OWN-3", "OWN-4", "OWN-5"];
		const table = (asked: Record<string, string> = {}, column = true) => `Issue key,Summary,Status${column ? ",Description" : ""}\n${keys.map((key) => `${key},Gauge,To Do${column ? `,${asked[key] ?? "Read it."}` : ""}\n`).join("")}`;
		const files: Record<string, string> = { "export.csv": table() };
		const lists: { items: string[]; note?: string }[] = [];
		chooseHandler = async () => "Import as single files";
		quickPickHandler = async (options) => (lists.push({ items: options.items.map((item: any) => `${item.label} | ${item.description}`), note: options.note }), lists.length === 1 ? options.items[0].value : null);
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "docs") return keys.filter((key) => files[`docs/tickets/${key}.md`]).map((key) => releaseTicket(key));
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "write" || method === "create") return ((files[path] = String(args[1])), { mtime: 1 });
				return null;
			},
			async () => {
				const again = () => viewDocs.importTickets(`${ROOT}/export.csv`);
				await again();
				expect(Object.keys(files)).toHaveLength(6);
				const change = (key: string, from: string, to: string) => (files[`docs/tickets/${key}.md`] = files[`docs/tickets/${key}.md`]!.replace(from, to));
				for (const key of ["OWN-1", "OWN-2", "OWN-3"]) change(key, "status: To Do", "status: Done");
				change("OWN-3", "Read it.", "Read it at dawn.");
				// An export without its column of descriptions says nothing of them, and what is known of them stays.
				files["export.csv"] = table({}, false);
				await again();
				expect(lists).toEqual([]);
				expect(state.messages.at(-1)?.text).toBe("5 tickets: 2 as they were, 3 changed only here.");
				files["export.csv"] = table({ "OWN-3": "Read it at noon.", "OWN-4": "Read it twice." });
				await again();
				expect(lists[0]).toEqual({
					items: ["OWN-3: Gauge | description; here meanwhile: status Done, description; then Done, and what it asks has changed", "OWN-4: Gauge | description", "Keep mine for all 2 | Not asked about again until the export says something new of them"],
					note: "2 others were changed only here. The export says nothing new of them.",
				});
				expect(currentReviewSync()!.note).toBe("Differs: description. Changed here meanwhile: status Done, description.");
				await currentReviewSync()!.onReject!(true);
				await new Promise((r) => setTimeout(r, 0));
				expect(state.messages.at(-1)?.text).toBe("5 tickets: 1 as they were, 2 changed only here, 2 kept as yours, where the export differs.");
				closeReview();
			},
		);
	});

	describe("[REQ-09] what an earlier export said of a ticket", () => {
		const FULL = "Issue key,Summary,Status,Priority,Due date,Description\nWL-1,Well 1,To Do,High,2026-05-01,Dip it daily.\nWL-2,Well 2,To Do,Low,,Dip it.\n";
		const path = "docs/tickets/WL-1.md";
		/** Imports this text, and leaves the list or takes its first one. Gives what the list has of that one, or else what the notice says. */
		type Imports = (text: string, take?: boolean) => Promise<string>;
		const withTicket = async (work: (from: Imports, files: Record<string, string>) => Promise<void>) => {
			const files: Record<string, string> = {};
			const { closeReview, currentReviewSync } = await import("../src/view/editor/Review");
			chooseHandler = async () => "Import as single files";
			let listed: string[] = [];
			let taken = false;
			quickPickHandler = async (options) => (listed.push(options.items[0].description), taken && listed.length === 1 ? options.items[0].value : null);
			await withMockBackend(
				(method, args) => {
					const at = String(args[0]).replace(`${ROOT}/`, "");
					if (method === "docs") return ["WL-1", "WL-2"].filter((key) => files[`docs/tickets/${key}.md`]).map((key) => releaseTicket(key));
					if (method === "read" && at in files) return { binary: false, text: files[at] };
					if (method === "write" || method === "create") return ((files[at] = String(args[1])), { mtime: 1 });
					return null;
				},
				() =>
					work(async (text, take = false) => {
						[files["export.csv"], listed, taken] = [text, [], take];
						await viewDocs.importTickets(`${ROOT}/export.csv`);
						if (take) {
							const review = currentReviewSync()!;
							await review.onAccept(review.proposed);
							closeReview();
							await new Promise((r) => setTimeout(r, 0));
						}
						return listed[0] ?? state.messages.at(-1)!.text;
					}, files),
			);
		};
		const SHORT = "Issue key,Summary,Status\nWL-1,Well 1,To Do\nWL-2,Well 2,To Do\n";

		test("is not known of one that was thrown away and is made anew from an export with fewer columns", () =>
			withTicket(async (from, files) => {
				expect(await from(FULL)).toBe("2 tickets: 2 new.");
				delete files[path];
				expect(await from(SHORT)).toBe("2 tickets: 1 new, 1 as they were.");
				expect(await from(FULL)).toBe("priority: none → High; due: none → 2026-05-01; description");
			}));

		test("nor of one that is again as it was before, whatever was taken into it since", () =>
			withTicket(async (from, files) => {
				await from(FULL);
				const first = files[path]!;
				expect(await from(FULL.replace("daily", "hourly"), true)).toBe("description");
				files[path] = first.replace("To Do", "Done");
				// It was worked on since: what it says is what was changed here.
				expect(await from(FULL.replace("daily", "hourly"))).toBe("2 tickets: 1 as they were, 1 changed only here.");
				files[path] = first;
				expect(await from(FULL.replace("daily", "at noon"))).toBe("description");
				expect(await from(SHORT)).toBe("2 tickets: 2 as they were.");
				expect(await from(FULL.replace("daily", "hourly"))).toBe("description");
			}));

		test("is no longer known of a field that was empty since, and it is asked about when it is set again", () =>
			withTicket(async (from, files) => {
				await from(FULL);
				files[path] = files[path]!.replace("2026-05-01", "2026-06-01");
				expect(await from(FULL.replace("2026-05-01", ""))).toBe("2 tickets: 2 as they were.");
				expect(await from(FULL)).toBe("due: 2026-06-01 → 2026-05-01");
			}));

		test("has changed in one that is laid out in another way here: it is told, and comes in beside the words that are there", () =>
			withTicket(async (from, files) => {
				await from(FULL);
				files[path] = files[path]!.replace("## What is asked", "## The task");
				expect(await from(FULL)).toBe("2 tickets: 2 as they were.");
				expect(await from(FULL.replace("daily", "at noon"), true)).toBe('description, under a new "What is asked"');
				expect(files[path]).toContain("# WL-1: Well 1\n\n## What is asked\n\nDip it at noon.\n\n## The task\n\nDip it daily.\n\n## What done looks like\n");
				expect(await from(FULL.replace("daily", "at noon"))).toBe("2 tickets: 2 as they were.");
			}));
	});

	test("[REQ-09] only what was answered is remembered: a look left with Esc comes again, and so does a ticket put back as it was", async () => {
		const { closeReview, currentReviewSync } = await import("../src/view/editor/Review");
		const text = (key: string, status: string) => `---\nticket: ${key}\ntitle: ${key}\nstatus: ${status}\n---\n\n# ${key}: ${key}\n\n## What is asked\n\nAsked.\n`;
		const old = text("ESC-1", "To Do");
		const files: Record<string, string> = { "docs/tickets/ESC-1.md": old, "export.csv": "Issue key,Summary,Status,Description\nESC-1,ESC-1,In Progress,Asked.\n" };
		const lists: number[] = [];
		quickPickHandler = async (options) => (lists.push(options.items.length), lists.length % 2 ? options.items[0].value : null);
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "docs") return [releaseTicket("ESC-1")];
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "write") return ((files[path] = String(args[1])), { mtime: 1 });
				return null;
			},
			async () => {
				const from = () => viewDocs.importTickets(`${ROOT}/export.csv`);
				const settle = () => new Promise((r) => setTimeout(r, 30));
				await from();
				await currentReviewSync()!.onReject!(false);
				closeReview();
				await settle();
				lists.length = 0;
				await from();
				expect(lists).toHaveLength(1);
				const review = currentReviewSync()!;
				await review.onAccept(review.proposed);
				closeReview();
				await settle();
				expect(files["docs/tickets/ESC-1.md"]).toContain("status: In Progress");
				lists.length = 0;
				await from();
				expect(lists).toEqual([]);
				// The change is discarded, or another branch has the ticket as it was.
				files["docs/tickets/ESC-1.md"] = old;
				await from();
				expect(lists).toHaveLength(1);
				closeReview();
				await settle();
				// What could not be compared is not taken for the same.
				lists.length = 0;
				files["docs/tickets/ESC-1.md"] = old.replace("---\n\n#", "\n#");
				files["export.csv"] = files["export.csv"]!.replace("In Progress", "In Review");
				await from();
				expect(lists).toEqual([]);
				files["docs/tickets/ESC-1.md"] = old;
				await from();
				expect(lists).toHaveLength(1);
				closeReview();
			},
		);
	});

	test("[REQ-09] an import takes the form of the tickets that are there without asking, and says what it leaves open and out", async () => {
		const { closeReview, currentReviewSync } = await import("../src/view/editor/Review");
		const files: Record<string, string> = {
			"docs/tickets/FRM-1/FRM-1.md": "---\nticket: FRM-1\ntitle: FRM-1\nstatus: Done\n---\n\n# FRM-1: FRM-1\n\n## What done looks like\n\n- [x] One row\n",
			"export.csv": 'Issue key,Summary,Status,Acceptance Criteria,Workshop,Comment\nFRM-1,FRM-1,Done,"* One row\n* Two rows",North,Please by Friday\nFRM-2,FRM-2,To Do,,,\n',
		};
		const asked: string[] = [];
		const shown: string[] = [];
		let here: DocFile[] = [{ ...releaseTicket("FRM-1"), path: `${ROOT}/docs/tickets/FRM-1/FRM-1.md`, ticketFolder: `${ROOT}/docs/tickets/FRM-1` }];
		chooseHandler = async (question) => (asked.push(question), null);
		quickPickHandler = async (options) => (shown.push(options.items[0].description ?? ""), options.items[0].value);
		await withMockBackend(
			(method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "docs") return here;
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "write" || method === "create") return ((files[path] = String(args[1])), { mtime: 1 });
				return null;
			},
			async () => {
				await viewDocs.importTickets(`${ROOT}/export.csv`);
				expect(asked).toEqual([]);
				expect(Object.keys(files)).toContain("docs/tickets/FRM-2/FRM-2.md");
				expect(shown).toEqual(["1 criterion new; 1 new comment; then Done, with 1 criterion open"]);
				const review = currentReviewSync()!;
				expect(review.effect).toBe("Take writes the right side into the ticket, which is then Done, with 1 criterion open.");
				await review.onAccept(review.proposed);
				closeReview();
				await new Promise((r) => setTimeout(r, 30));
				expect(state.messages.at(-1)?.text).toBe("2 tickets: 1 new, 1 updated. FRM-1 is Done, with 1 criterion open. Not taken in: the column Workshop. A comment without a day came in as it stands, and may name somebody.");
				expect(files["docs/tickets/FRM-1/FRM-1.md"]).toContain("Please by Friday");
				// A project that has no ticket yet has no form to take.
				here = [];
				files["export.csv"] = "Issue key,Summary\nFRM-9,FRM-9\n";
				await viewDocs.importTickets(`${ROOT}/export.csv`);
				expect(asked).toHaveLength(1);
			},
		);
	});

	test("[REQ-01] what is new is in a list of its own, and the menu beside it has the rest in three groups", async () => {
		const { splitDocsMenu } = await import("../src/view/panels/Docs");
		const item = (label: string) => ({ label, run: () => {} });
		const { fresh, rest } = splitDocsMenu([item("New ticket…"), item("Import tickets…"), "separator", item("Update catalogs"), "separator", item("New plan…"), "separator", item("Export Release Bundle…"), item("Import Word / HTML doc…")]);
		expect(fresh.map((each) => each.label)).toEqual(["New ticket…", "New plan…"]);
		expect(rest.map((each) => (each === "separator" ? "-" : each.label))).toEqual(["Import tickets…", "Import Word / HTML doc…", "-", "Update catalogs", "-", "Export Release Bundle…"]);
	});

	/** How many times Git was asked for a ticket's commits at once, at the most; with a pause it can be seen. */
	const gitAsked = { now: 0, most: 0, pause: false, logs: [] as string[], head: undefined as string | undefined };
	/** Exports the release bundle of `tickets` as Markdown, over a workspace of `files`, and gives back what is written. */
	async function bundleOf(
		tickets: DocFile[], files: Record<string, string>, git: { log: Record<string, string[]>; open?: string[]; moves?: unknown[] } | null, more: DocFile[] = [],
		further?: { path: string; name: string; files: Record<string, string>; log: Record<string, string[]> | null },
		act: () => Promise<unknown> = () => viewDocs.exportReleaseBundle("markdown", { release: "R1", tickets }),
	) {
		let written = "";
		askHandler = async (_message, initial) => initial ?? "x";
		quickPickHandler = async () => "bundle";
		await withMockBackend(
			async (method, args) => {
				const path = String(args[0]).replace(`${ROOT}/`, "");
				if (method === "docs") return [...tickets, ...more];
				if (method === "files") return [...Object.keys(files).map((name) => `${ROOT}/${name}`), ...Object.keys(further?.files ?? {}).map((name) => `${further!.path}/${name}`)];
				if (method === "gitTags" || method === "manifest") return [];
				if (method === "sizes") return {};
				if (method === "gitHeadSha") return git && "deadbeefcafe";
				if (further && method === "gitStatus" && args[0] === further.path) return further.log && { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
				if (further && method === "gitTicketLog" && args[2] === further.path) {
					if (!further.log) throw new Error("asked for commits where there is no repository");
					const names = further.log[path] ?? [];
					return names.length ? [{ sha: path, shortSha: path, time: 1, author: "", subject: path, files: names.map((name) => ({ status: "M", path: name, inWorkspace: true })) }] : [];
				}
				if (further && method === "read" && String(args[0]).startsWith(`${further.path}/`)) return { binary: false, text: further.files[String(args[0]).slice(further.path.length + 1)] };
				if (method === "gitStatus") return git && { branch: "main", head: gitAsked.head, detached: false, initial: false, ahead: 0, behind: 0, files: (git.open ?? []).map((name) => ({ path: `${ROOT}/${name}`, staged: null, unstaged: "modified" })) };
				if (method === "gitMovesSince") return git?.moves ?? [];
				if (method === "gitTicketLog") {
					gitAsked.logs.push(path);
					if (!git) throw new Error("asked for commits where there is no repository");
					const names = git.log[path] ?? [];
					const commits = names.length ? [{ sha: path, shortSha: path, time: 1, author: "", subject: path, files: names.map((name) => ({ status: "M", path: name, inWorkspace: true })) }] : [];
					if (!gitAsked.pause) return commits;
					gitAsked.most = Math.max(gitAsked.most, ++gitAsked.now);
					// The first asked answers after the second: the order of the list is the tickets', not the answers'.
					if (path.endsWith("-01")) for (const end = Date.now() + 5000; gitAsked.most < 2 && Date.now() < end; ) await Bun.sleep(5);
					await Bun.sleep(path.endsWith("-01") ? 60 : 5);
					return gitAsked.now--, commits;
				}
				if (method === "read" && path in files) return { binary: false, text: files[path] };
				if (method === "stat") throw new Error("ENOENT");
				if (method === "write") return void (written = String(args[1])), { mtime: 1 };
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				const stop = createRoot((dispose) => (useProject(), dispose));
				await new Promise((r) => setTimeout(r, 220));
				const before = state.workspace;
				if (further)
					setState((s) => {
						s.workspace = { ...before!, folders: [{ path: ROOT, name: "main" }, { path: further.path, name: further.name }] } as any;
					});
				try {
					const saved = (globalThis as any).URL.createObjectURL;
					const blobs: Blob[] = [];
					// A page of its own to download from: another file's may stand here when the files run together.
					const page = (globalThis as any).document;
					(globalThis as any).document = { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {}, removeChild() {} } };
					(globalThis as any).URL.createObjectURL = (blob: Blob) => (blobs.push(blob), "blob:x");
					try {
						await act();
					} finally {
						(globalThis as any).URL.createObjectURL = saved;
						(globalThis as any).document = page;
					}
					if (!written && blobs[0]) written = await blobs[0].text();
				} finally {
					if (further) setState((s) => void (s.workspace = before));
					stop();
				}
			},
		);
		return written;
	}
	const releaseTicket = (ticket: string, more: Partial<DocFile> = {}): DocFile => ({
		path: `${ROOT}/docs/tickets/${ticket}.md`, name: `${ticket}.md`, group: "tickets", exists: true, ticket, title: ticket, status: "done", release: "R1", ...more,
	});

	test("[REQ-21] a release bundle holds the scripts the commits of its tickets changed, names what is not committed, and imports no test, seed or caller", async () => {
		const settings: DocFile = { path: `${ROOT}/docs/registries/settings.csv`, name: "settings.csv", group: "registries", exists: true, ticketCodeRefs: { "lims-7": ["src/Uses.ssl"] } };
		const md = await bundleOf(
			[releaseTicket("LIMS-7"), releaseTicket("LIMS-8"), releaseTicket("LIMS-9")],
			{
				"docs/tickets/LIMS-7.md": "---\nticket: LIMS-7\n---\n",
				"docs/tickets/LIMS-8.md": "---\nticket: LIMS-8\n---\n\n### The way back\n\n1. Put the old one back.\n\n#### After\n\nTell the lab.\n\n### Notes\n\nNo.\n",
				"docs/registries/settings.csv": "name,used by,ticket\nDAYS,src/Uses.ssl,LIMS-7\n",
				"src/Rules.ssl": ":RETURN 1;", "src/Uses.ssl": ":RETURN 1;", "tests/RulesTests.ssl": ":RETURN 1;",
				"schema/tables.sql": "CREATE TABLE LOTS (ID INT);\nCREATE TABLE RUNS (ID INT);", "schema/seed.sql": "INSERT INTO LOTS VALUES (1);", "schema/other.sql": "CREATE TABLE OTHER (ID INT);",
			},
			{ log: { "LIMS-7": ["src/Rules.ssl", "tests/RulesTests.ssl", "schema/tables.sql", "schema/seed.sql"], "LIMS-8": ["docs/tickets/LIMS-8.md"] }, open: ["src/Uses.ssl"] },
			[settings],
		);
		expect(md.match(/^- \[ \] Import .*$/gm)).toEqual(["- [ ] Import SSL Script `src/Rules.ssl` (LIMS-7)."]);
		expect(md.match(/^- \[ \] Apply (?!setting).*$/gm)).toEqual(["- [ ] Apply table DDL `LOTS`, `RUNS` (`schema/tables.sql`)."]);
		expect(md).toContain("- [ ] Execute test script `tests/RulesTests.ssl` (LIMS-7).");
		expect(md).toContain("what LIMS-9 changed.");
		expect(md).not.toContain("LIMS-8 changed");
		expect(md).toContain("Only documents changed for LIMS-8.");
		expect(md).toMatch(/^\| LIMS-9 \| NOTHING OPEN \| .* \| Not known from the commits or the links: LIMS-9 \|$/m);
		expect(md).toMatch(/^\| LIMS-7 \| READY \| .* \| All clear \|$/m);
		expect(md).toContain("One file is not committed");
		expect(md).toContain("as it is now: `src/Uses.ssl`.");
		expect(md).not.toContain(ROOT);
		expect(md).toContain("**LIMS-8:**\n\n1. Put the old one back.\n\n#### After\n\nTell the lab.\n\n## Promotion");
	});

	/** The language server says that `src/Rules.ssl` calls a script no ticket changed, one that is not there, a procedure that is not, and one in the release. */
	async function withCalls(run: () => Promise<void>, indexing = () => false, renamed: string[] = []) {
		const { session } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		const uri = (name: string) => monaco.Uri.file(`${ROOT}/${name}`).toString();
		const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
		const at = (name: string) => ({ uri: uri(name), range });
		const before = { capabilities: session.capabilities, request: session.request, waitReady: session.waitReady, lsp: state.lsp.state };
		session.capabilities = { experimental: { ssl: { callGraph: 1 } } };
		(session as any).waitReady = async () => {};
		(session as any).request = async () => ({
			indexing: indexing(),
			nodes: [
				...["src/Rules.ssl", "src/Shared.ssl", "src/Held.ssl"].map((name) => ({ id: name, kind: "script", name, location: at(name) })),
				{ id: "gone", kind: "unresolved", name: "Reagents.Gone" },
				{ id: "typo", kind: "unresolved", name: "Mistyped" },
				{ id: "hold", kind: "procedure", name: "Hold", location: at("src/Held.ssl") },
			],
			edges: [
				{ from: "src/Rules.ssl", to: "src/Shared.ssl", kind: "ExecFunction", resolved: true, location: at("src/Rules.ssl") },
				{ from: "src/Rules.ssl", to: "src/Held.ssl", kind: "ExecFunction", resolved: true, location: at("src/Rules.ssl") },
				{ from: "src/Rules.ssl", to: "gone", kind: "ExecFunction", resolved: false, location: at("src/Rules.ssl") },
				{ from: "src/Rules.ssl", to: "typo", kind: "DoProc", resolved: false, location: at("src/Rules.ssl") },
				// By the name of its procedure alone the server finds it in a script of another name.
				...renamed.map((name) => ({ from: name, to: "hold", kind: "ExecFunction", resolved: true, target: "Reagents.Gone.Hold", location: at(name) })),
			],
		});
		setState((s) => void (s.lsp.state = "running"));
		flush();
		// A server that goes on reading is not waited for as long as the app does.
		const { callsWait } = viewDocs;
		const waited = callsWait.ms;
		callsWait.ms = 400;
		try {
			await run();
		} finally {
			callsWait.ms = waited;
			session.capabilities = before.capabilities;
			(session as any).request = before.request;
			(session as any).waitReady = before.waitReady;
			setState((s) => void (s.lsp.state = before.lsp));
			flush();
		}
	}
	const calling = { "docs/tickets/LIMS-7.md": "---\nticket: LIMS-7\n---\n", "src/Rules.ssl": ":RETURN 1;", "src/Held.ssl": ":RETURN 1;", "src/Shared.ssl": ":RETURN 1;" };
	const changed = { log: { "LIMS-7": ["src/Rules.ssl", "src/Held.ssl"] } };

	test("[REQ-21] a release names what its scripts call and it does not hold, imports none of it, and Output keeps the warning", async () => {
		await withCalls(async () => {
			const from = snapshot(state.outputEntries).length;
			const md = await bundleOf([releaseTicket("LIMS-7")], calling, changed);
			expect(md).toContain("> [!warning] One script that is called is not in the list\n> No ticket changed it, so the target has to have it already: `src/Shared.ssl` (called by `src/Rules.ssl`).");
			expect(md).toContain("> [!warning] One name that is called is not in this folder\n> Make sure that the target has it: `Reagents.Gone` (called by `src/Rules.ssl`).");
			expect(md).not.toContain("Mistyped");
			expect(md.match(/^- \[ \] Import .*$/gm)).toEqual(["- [ ] Import SSL Script `src/Held.ssl` (LIMS-7).", "- [ ] Import SSL Script `src/Rules.ssl` (LIMS-7)."]);
			const said = snapshot(state.outputEntries).slice(from);
			expect(said.filter((entry) => entry.level === "warn").map((entry) => entry.text)).toEqual([
				"One name that is called is not in this folder. Make sure that the target has it: Reagents.Gone (called by src/Rules.ssl).",
				"One script that is called is not in the list. No ticket changed it, so the target has to have it already: src/Shared.ssl (called by src/Rules.ssl).",
			]);
			expect(said.some((entry) => entry.text.startsWith("Before this goes out: "))).toBe(true);
		});
	});

	test("[REQ-21] where the language server cannot say what calls what, a release says that it was not looked at", async () => {
		await withCalls(async () => {
			const md = await bundleOf([releaseTicket("LIMS-7")], calling, changed);
			expect(md).toContain("What these scripts call was not looked at: the language server did not say.");
			expect(md).not.toContain("Shared.ssl");
		}, () => true);
	});

	test("[REQ-21] [REQ-18] Health has what an open release needs looked at for as long as it is so, and looks again once the server has read the files", async () => {
		const { releaseChecks, refreshReleaseChecks } = await import("../src/view/releaseChecks");
		let reading = true;
		const seen: { known: boolean; texts: string[] }[] = [];
		const look = async () => {
			const known = await refreshReleaseChecks();
			flush();
			seen.push({ known, texts: releaseChecks().map((check) => `${check.level}: ${check.text}`) });
		};
		await withCalls(async () => {
			await bundleOf([releaseTicket("LIMS-7", { status: "in-progress" })], calling, { ...changed, open: ["src/Held.ssl", ".ssl-studio/settings.json"] }, [], undefined, async () => {
				await look();
				reading = false;
				await look();
			});
			// Everything of it is done: it is out, or as good as.
			await bundleOf([releaseTicket("LIMS-7")], calling, changed, [], undefined, look);
			// In two releases it is looked at for each, and the two together are none.
			await bundleOf([releaseTicket("LIMS-7", { status: "in-progress", release: "R1, R2" })], calling, changed, [], undefined, look);
		}, () => reading);
		const uncommitted = "note: One file is not committed, so no release holds it as it is now: src/Held.ssl.";
		expect(seen).toEqual([
			{ known: false, texts: [uncommitted] },
			{
				known: true,
				texts: [
					"warn: Release R1 calls what is not in this folder: Reagents.Gone (called by src/Rules.ssl). Make sure that the target has it.",
					"note: Release R1 calls scripts that are not in it, and the target has to have them: src/Shared.ssl (called by src/Rules.ssl).",
					uncommitted,
				],
			},
			{ known: true, texts: [] },
			{
				known: true,
				texts: ["R1", "R2"].flatMap((release) => [
					`warn: Release ${release} calls what is not in this folder: Reagents.Gone (called by src/Rules.ssl). Make sure that the target has it.`,
					`note: Release ${release} calls scripts that are not in it, and the target has to have them: src/Shared.ssl (called by src/Rules.ssl).`,
				]),
			},
		]);
	});

	test("[REQ-21] the commits of a release's tickets are asked for again only after another commit, and those of a ticket without one each time", async () => {
		const { refreshReleaseChecks } = await import("../src/view/releaseChecks");
		const open = (ticket: string) => releaseTicket(ticket, { status: "in-progress" });
		const asked: string[][] = [];
		try {
			await withCalls(() =>
				bundleOf([open("LIMS-7"), open("LIMS-8")], calling, changed, [], undefined, async () => {
					for (const head of ["1".repeat(40), "1".repeat(40), "2".repeat(40)]) {
						gitAsked.head = head;
						gitAsked.logs.length = 0;
						await refreshReleaseChecks();
						asked.push([...gitAsked.logs].sort());
					}
				}).then(() => {}),
			);
		} finally {
			gitAsked.head = undefined;
		}
		expect(asked).toEqual([["LIMS-7", "LIMS-8"], ["LIMS-8"], ["LIMS-7", "LIMS-8"]]);
	});

	test("[REQ-18] Health has the calls that lead to a script that is not here, though others of its category are", async () => {
		const { LOOKED_AT_UNASKED, releaseChecks, refreshReleaseChecks, useReleaseChecksCount } = await import("../src/view/releaseChecks");
		const bySelf: unknown[] = [];
		const seen: string[][] = [];
		const look = async (withCalls: boolean) => {
			await refreshReleaseChecks(withCalls);
			flush();
			seen.push(releaseChecks().map((check) => `${check.path.replace(/^.*[\\/]/, "")}:${check.line} ${check.level} ${check.text}`));
		};
		await withCalls(async () => {
			await bundleOf([], { ...calling, "src/Reagents/Lots.ssl": ":RETURN 1;" }, { log: {} }, [], undefined, async () => {
				// The shell's own count does not ask for every call; what Health found stays.
				await look(false);
				await look(true);
				await look(false);
				// Counted beside the open script's name, it is listed there too.
				const { Health } = await import("../src/view/panels/Health");
				const g = globalThis as any;
				const listed: string[] = [];
				const go = (node: any): void => {
					if (Array.isArray(node)) return node.forEach(go);
					if (!node || typeof node !== "object" || ("when" in (node.props ?? {}) && !node.props.when)) return;
					if (Array.isArray(node.props?.each)) listed.push(...node.props.each.flatMap((one: any) => (typeof one?.text === "string" ? [one.text] : [])));
					const { when, children } = node.props ?? {};
					go(when && typeof children === "function" ? children(() => when) : children);
				};
				setState((s) => void (s.groups = [{ tabs: [`${ROOT}/src/Rules.ssl`], active: `${ROOT}/src/Rules.ssl` }]));
				flush();
				g.__sslCaptureJsx = true;
				try {
					createRoot((dispose) => (go(Health()), dispose))();
				} finally {
					delete g.__sslCaptureJsx;
					setState((s) => void (s.groups = [{ tabs: [], active: null }]));
					flush();
				}
				expect(listed).toContain("Reagents.Gone is not here, and 3 files call it: Rules.ssl, Shared.ssl, Held.ssl.");
				// One that is here under another category is named, as what there is: whether it is meant cannot be told from here.
				const { session } = await import("../src/view/lsp/session");
				const { monaco } = await import("../src/view/editor/monaco");
				const at = (name: string) => ({ uri: monaco.Uri.file(`${ROOT}/${name}`).toString(), range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } });
				const names = ["src/Rules.ssl", "src/Reagents/Lots.ssl"];
				(session as any).request = async () => ({
					indexing: false,
					nodes: names.map((name) => ({ id: name, kind: "script", name, location: at(name) })),
					edges: [
						{ from: names[0], to: names[1], kind: "ExecFunction", resolved: true, target: "Reagents.Lots", location: at(names[0]!) },
						// By its old category; the server finds the script by its own name.
						{ from: names[0], to: names[1], kind: "ExecFunction", resolved: true, target: "Chemicals.Lots.Of", location: at(names[0]!) },
					],
				});
				await refreshReleaseChecks(true);
				flush();
				expect(releaseChecks().map((check) => check.text)).toEqual(["Chemicals.Lots is not here, and Rules.ssl calls it. There is a Reagents.Lots here."]);
				// Once they are mended the shell sees that by itself: its icon went on counting them until Health was opened.
				(session as any).request = async () => ({ indexing: false, nodes: [], edges: [] });
				const stop = createRoot((dispose) => (useReleaseChecksCount(5, 1000), dispose));
				setState((s) => void (s.treeVersion += 1));
				flush();
				for (let i = 0; i < 1000 && releaseChecks().length; i++) await new Promise((done) => setTimeout(done, 5));
				stop();
				expect(releaseChecks()).toEqual([]);
			});
		}, undefined, ["src/Shared.ssl", "src/Held.ssl"]);
		// After a change of commit it looks by itself, once, and again when the server was started anew: a pull brings calls to
		// what has another name here. Not in a large project.
		await withCalls(async () => {
			for (const scripts of [1, LOOKED_AT_UNASKED]) {
				gitAsked.head = "3".repeat(40);
				const files = { ...calling, "src/Reagents/Lots.ssl": ":RETURN 1;", ...Object.fromEntries(Array.from({ length: scripts }, (_, at) => [`src/More/S${at}.ssl`, ""])) };
				await bundleOf([], files, { log: {} }, [], undefined, async () => {
					const { session } = await import("../src/view/lsp/session");
					const answer = (session as any).request;
					let asked = 0;
					(session as any).request = async () => ({ indexing: false, nodes: [], edges: [] });
					await refreshReleaseChecks(true);
					(session as any).request = async () => (asked++, answer());
					const stop = createRoot((dispose) => (useReleaseChecksCount(5, 20), dispose));
					flush();
					await new Promise((done) => setTimeout(done, 60));
					const first = asked;
					setState((s) => void (s.lsp.state = "stopped"));
					flush();
					setState((s) => void (s.lsp.state = "running"));
					flush();
					await new Promise((done) => setTimeout(done, 60));
					stop();
					gitAsked.head = undefined;
					bySelf.push([releaseChecks().map((check) => check.text), first, asked]);
				});
			}
		});
		expect(bySelf).toEqual([[["Reagents.Gone is not here, and Rules.ssl calls it."], 1, 2], [[], 0, 0]]);
		const lost = ["Rules.ssl:1 warn Reagents.Gone is not here, and 3 files call it: Rules.ssl, Shared.ssl, Held.ssl."];
		expect(seen).toEqual([[], lost, lost]);
	});

	test("[REQ-21] a release of many tickets asks Git for several at a time, and lists them in the order of the tickets", async () => {
		const keys = Array.from({ length: 15 }, (_, at) => `LIMS-${String(at + 1).padStart(2, "0")}`);
		Object.assign(gitAsked, { now: 0, most: 0, pause: true });
		try {
			const md = await bundleOf(
				keys.map((key) => releaseTicket(key)),
				Object.fromEntries(keys.map((key) => [`src/Of${key.slice(5)}.ssl`, ":RETURN 1;"])),
				{ log: Object.fromEntries(keys.map((key) => [key, [`src/Of${key.slice(5)}.ssl`]])) },
			);
			expect(gitAsked.most).toBeGreaterThan(1);
			expect(gitAsked.most).toBeLessThanOrEqual(6);
			expect([...md.matchAll(/^- \[ \] Import SSL Script `src\/Of(\d+)\.ssl`/gm)].map((found) => found[1])).toEqual(keys.map((key) => key.slice(5)));
		} finally {
			gitAsked.pause = false;
		}
	});

	test("[REQ-21] a script that a later commit without the ticket renamed is in the bundle, and one that was removed is named", async () => {
		const md = await bundleOf(
			[releaseTicket("LIMS-7")],
			{ "docs/tickets/LIMS-7.md": "---\nticket: LIMS-7\n---\n", "src/New.ssl": ":RETURN 1;" },
			{
				log: { "LIMS-7": ["src/Old.ssl", "src/Dropped.ssl"] },
				moves: [{ sha: "m", shortSha: "m", time: 2, author: "", subject: "Tidy", files: [{ status: "R090", from: "src/Old.ssl", path: "src/New.ssl", inWorkspace: true }, { status: "D", path: "src/Dropped.ssl", inWorkspace: true }] }],
			},
		);
		expect(md).toContain("- [ ] Import SSL Script `src/New.ssl` (LIMS-7; was src/Old.ssl).");
		expect(md).toContain("One file that was changed is not in the list");
		expect(md).toContain("`src/Dropped.ssl` (LIMS-7)");
	});

	test("[REQ-21] what a ticket changed in another folder of the workspace is in the bundle, under that folder's name, and its SQL is read there", async () => {
		const shared = { path: "/elsewhere/shared-code", name: "Shared", files: { "src/Common.ssl": ":RETURN 1;", "schema/seed.sql": "INSERT INTO LOTS VALUES (1);", "web.config": "<x/>" } };
		const ticket = releaseTicket("LIMS-7");
		const files = { "docs/tickets/LIMS-7.md": "---\nticket: LIMS-7\n---\n", "src/Rules.ssl": ":RETURN 1;" };
		const md = await bundleOf([ticket], files, { log: { "LIMS-7": ["src/Rules.ssl"] } }, [], { ...shared, log: { "LIMS-7": ["src/Common.ssl", "schema/seed.sql", "web.config"] } });
		expect(md.match(/^- \[ \] Import .*$/gm)?.sort().reverse()).toEqual(["- [ ] Import SSL Script `src/Rules.ssl` (LIMS-7).", "- [ ] Import SSL Script `Shared/src/Common.ssl` (LIMS-7)."]);
		expect(md).toContain("Run it only where the target needs it: `Shared/schema/seed.sql`.");
		expect(md).toContain("Also changed, and in none of the lists: `Shared/web.config` (LIMS-7).");
		expect(md).not.toContain("/elsewhere");
		const without = await bundleOf([ticket], files, { log: { "LIMS-7": ["src/Rules.ssl"] } }, [], { ...shared, log: null });
		expect(without).toContain("There is no Git repository in Shared: of what is there, only the links are known.");
	});

	test("[REQ-21] the way back is the section that says rollback, not the ticket's title or a part that is built", () => {
		const of = viewDocs.extractRollbackSection;
		expect(of("# RGT-7: Undo an approval\n\nWork.\n\n## The undo log\n\nA table.\n\n## Rollback\n\nPut it back.\n\n## Notes\n")).toBe("Put it back.");
		expect(of("# RGT-7: Undo an approval\n\nWork.\n\n## Notes\n\nNo.\n")).toBe("");
		expect(of("# RGT-7\n\n### The way back\n\n1. One.\n\n#### After\n\nTell.\n\n### Next\n")).toBe("1. One.\n\n#### After\n\nTell.");
		expect(of("# Rollback plan\n\nAll of it.\n\n## Step\n\nTwo.\n")).toBe("All of it.\n\n## Step\n\nTwo.");
		expect(of("# A\n\n```\n## Rollback\nno\n```\n")).toBe("");
	});

	test("[REQ-21] without a Git repository a release bundle is what the documents link to, and says so", async () => {
		const md = await bundleOf(
			[releaseTicket("LIMS-7", { codeRefs: ["src/Rules.ssl"] })],
			{ "docs/tickets/LIMS-7.md": "---\nticket: LIMS-7\n---\n", "src/Rules.ssl": ":RETURN 1;" },
			null,
		);
		expect(md).toContain("There is no Git repository here");
		expect(md).toContain("- [ ] Import SSL Script `src/Rules.ssl` (LIMS-7; linked, no commit).");
		expect(md).toContain("Settings and roles: none written down for these tickets");
	});

	test("D10 [CTR-07][STATE-02]: Docs.tsx bulkBundleOrRtm guards startRoot across quickPick before exporting", () => {
		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		const s = docsSrc.indexOf("const bulkBundleOrRtm = async () => {");
		const e = docsSrc.indexOf("const bulkArchive = async () => {", s);
		expect(s).toBeGreaterThan(-1);
		expect(e).toBeGreaterThan(s);
		const block = docsSrc.slice(s, e);
		expect(block).toContain("startRoot");
		const guardIdx = Math.max(block.indexOf("sameWorkspace(startRoot,"), block.indexOf("!== startRoot"));
		expect(guardIdx).toBeGreaterThan(-1);
		expect(block.indexOf("startRoot")).toBeLessThan(block.indexOf("await quickPick"));
		expect(guardIdx).toBeGreaterThan(block.indexOf("await quickPick"));
		expect(guardIdx).toBeLessThan(block.indexOf("exportReleaseBundle("));
	});

	test("D11 [CTR-07][STATE-02][REQ-21]: exportDeploymentManifest ('docx') aborts if workspace switches while expanding rollback transclusion", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-92.md`;
		const stepsPath = `${ROOT}/docs/knowledge/reference/rollback-steps.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-92.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-92",
			title: "Manifest Transclusion Switch",
			status: "open",
		};
		const stepsDoc: DocFile = {
			path: stepsPath,
			name: "reference/rollback-steps.md",
			group: "knowledge",
			kind: "reference",
			exists: true,
			title: "Rollback Steps",
		};
		let askCalls = 0;
		let exportDocxCalls = 0;
		askHandler = async () => {
			askCalls++;
			return "docs/exports/LIMS-92-deployment-manifest.docx";
		};
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc, stepsDoc];
				if (method === "gitHeadSha") return "cafebabe";
				if (method === "gitTicketLog") return [];
				if (method === "manifest") return [];
				if (method === "read") {
					const p = String(args[0]);
					if (p === ticketPath) {
						return {
							binary: false,
							text: "---\nticket: LIMS-92\ntitle: Manifest Transclusion Switch\nstatus: open\n---\n\n# LIMS-92\n\n## Rollback\n\n![[rollback-steps]]\n",
						};
					}
					if (p === stepsPath) {
						// Workspace switches while expandTransclusionsForExport reads `rollback-steps.md`
						setState((s) => {
							s.workspace = {
								root: "/ws/switched-d",
								name: "switched-d",
								folders: [{ path: "/ws/switched-d", name: "switched-d", primary: true }],
							};
						});
						flush();
						return { binary: false, text: "# Rollback Steps\n\nRevert script.\n" };
					}
				}
				if (method === "exportDocx") {
					exportDocxCalls++;
					return { path: "/ws/switched-d/docs/exports/LIMS-92-deployment-manifest.docx" };
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.exportDeploymentManifest(ticketPath, "LIMS-92", "docx");
				} finally {
					stop?.();
				}
			},
		);
		expect(state.workspace?.root).toBe("/ws/switched-d");
		expect(askCalls).toBe(0);
		expect(exportDocxCalls).toBe(0);
	});

	test("D12 [CTR-07][STATE-02][REQ-07][REQ-12][REQ-13]: cloneTicket aborts on root switch and all multi-prompt/wizard/bulk writers guard startRoot", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-93.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-93.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-93",
			title: "Clone Source",
			status: "open",
		};
		let createCalls = 0;
		let writeCalls = 0;
		let chooseCalls = 0;
		let askStep = 0;
		askHandler = async () => {
			askStep++;
			if (askStep === 1) return "LIMS-94";
			// Switch workspace during title prompt
			setState((s) => {
				s.workspace = {
					root: "/ws/switched-e",
					name: "switched-e",
					folders: [{ path: "/ws/switched-e", name: "switched-e", primary: true }],
				};
			});
			flush();
			return "Clone Source (copy)";
		};
		chooseHandler = async (_prompt, opts) => {
			chooseCalls++;
			return opts?.[0] ?? null;
		};

		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc];
				if (method === "read" && String(args[0]) === ticketPath) {
					return { binary: false, text: "---\nticket: LIMS-93\ntitle: Clone Source\nstatus: open\n---\n\n# LIMS-93\n" };
				}
				if (method === "create") {
					createCalls++;
					return {};
				}
				if (method === "write") {
					writeCalls++;
					return { mtime: 5000 };
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.cloneTicket(ticketPath);
				} finally {
					stop?.();
				}
			},
		);
		expect(askStep).toBe(2);
		expect(state.workspace?.root).toBe("/ws/switched-e");
		expect(chooseCalls).toBe(0);
		expect(createCalls).toBe(0);
		expect(writeCalls).toBe(0);

		// Structural holistic CTR-07 coverage across D12 + P3 async writers in projectDocs.ts
		const pdSrc = readSrc("src/view/projectDocs.ts");
		for (const [startNeedle, endNeedle] of [
			["export async function cloneTicket(", "function extractUncheckedChecklistLines("],
			["export async function setStatus(", "export async function tickTask("],
			["export async function promoteQuestionToDecision(", "export async function appendNoteToTicket("],
			["export async function generateSchemaDocFromSql(", "export async function generateSqlFromSchemaDoc("],
			["export async function newTicket(", "export async function createTicketFolder("],
			["export async function newTicketFile(", "export async function importTickets("],
			["export async function newSpec(", "function codeAtHand("],
			["export async function newKnowledge(", "const catalogSaid ="],
			["export async function newSchema(", "const WAYS:"],
			["export async function newRegistry(", "export async function setStatus("],
			["export async function promoteToKnowledge(", "export function snippetHolding("],
			["export async function saveAsSnippet(", "export async function promoteQuestionToDecision("],
			["export async function updateManifest(", "export async function linkDocumentToTicket("],
			["async function followPaths(", "async function followPlanPaths("],
		] as const) {
			const s = pdSrc.indexOf(startNeedle);
			const e = pdSrc.indexOf(endNeedle, s);
			expect(s, `${startNeedle} exists`).toBeGreaterThan(-1);
			expect(e, `${endNeedle} exists`).toBeGreaterThan(s);
			const fn = pdSrc.slice(s, e);
			expect(fn, `${startNeedle} captures startRoot/wsRoot`).toMatch(/startRoot|wsRoot/);
			expect(fn, `${startNeedle} guards workspace switch`).toMatch(/sameWorkspace\((?:startRoot|wsRoot),|!== (?:startRoot|wsRoot)/);
		}

		// P3: saveExportFile uses static inApp and guards browser fallback after async content()
		const saveExp = pdSrc.slice(
			pdSrc.indexOf("async function saveExportFile("),
			pdSrc.indexOf("async function rasterizeVectorAndWebpImagesForDocx("),
		);
		expect(saveExp).not.toContain('await import("./backend")');
		expect(Math.max(saveExp.lastIndexOf("!== startRoot"), saveExp.lastIndexOf("sameWorkspace(startRoot"))).toBeGreaterThan(saveExp.indexOf("fallbackDest"));

		// P3 & C2-P2-5: Docs.tsx bulk loops break cleanly if workspace switches mid-batch (including workspaceKey changes)
		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		for (const [startNeedle, endNeedle] of [
			["const bulkSetStatus = async () => {", "const bulkAddTag = async () => {"],
			["const bulkAddTag = async () => {", "const bulkSetRelease = async () => {"],
			["const bulkSetRelease = async () => {", "const bulkGovernance = async () => {"],
			["const bulkGovernance = async () => {", "const bulkBundleOrRtm = async () => {"],
		] as const) {
			const s = docsSrc.indexOf(startNeedle);
			const e = docsSrc.indexOf(endNeedle, s);
			const fn = docsSrc.slice(s, e);
			expect(fn, `${startNeedle} breaks mid-loop on workspace/key/epoch switch`).toContain("if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;");
		}
	});

	test("D13 [CTR-07][STATE-02][REQ-08][KNOB-02]: pickActiveTicket aborts cleanly if workspace switches while QuickPick is open", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-A.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-A.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-A",
			title: "Workspace A Ticket",
			status: "open",
		};
		let saveSettingsCalls = 0;
		quickPickHandler = async () => {
			setState((s) => {
				s.workspace = {
					root: "/ws/switched-f",
					name: "switched-f",
					folders: [{ path: "/ws/switched-f", name: "switched-f", primary: true }],
				};
			});
			flush();
			return { kind: "select", ticket: "LIMS-A" };
		};

		await withMockBackend(
			(method) => {
				if (method === "docs") return [ticketDoc];
				if (method === "saveSettings") {
					saveSettingsCalls++;
					return { ...state.settings };
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.pickActiveTicket();
				} finally {
					stop?.();
				}
			},
		);

		expect(state.workspace?.root).toBe("/ws/switched-f");
		expect(saveSettingsCalls).toBe(0);
	});

	/** The project's documents as given, for as long as something is done with them. */
	const withDocs = async (files: DocFile[], answer: (method: string, args: any[]) => unknown, run: () => Promise<void>) =>
		withMockBackend(
			(method, args) => (method === "docs" ? files : answer(method, args)),
			async () => {
				const { createRoot } = await import("solid-js");
				const stop = createRoot((dispose) => (useProject(), dispose));
				await new Promise((r) => setTimeout(r, 220));
				try {
					await run();
				} finally {
					stop();
				}
			},
		);

	test("[REQ-08] an active ticket that is not on this branch is named in the picker and can be cleared", async () => {
		let asked: any;
		const saved: any[] = [];
		quickPickHandler = (options) => ((asked = options), options.items.find((item: any) => item.value.kind === "clear")?.value ?? null);
		setState((s) => {
			s.settings.activeTicket = "BIO-305";
		});
		flush();
		await withDocs(
			[],
			(method, args) => (method === "saveSettings" ? (saved.push(args), { ...state.settings, activeTicket: "" }) : null),
			async () => {
				await viewDocs.pickActiveTicket();
				// It is saved without being waited for.
				for (let i = 0; i < 1000 && !saved.length; i++) await new Promise((r) => setTimeout(r, 5));
			},
		);
		expect(asked?.title).toBe("Active ticket: BIO-305, which is not among the tickets here");
		expect(asked.items.map((item: any) => item.label)).toEqual(["Clear active ticket (BIO-305)"]);
		expect(saved).toHaveLength(1);
		expect(JSON.stringify(saved[0])).toContain('"activeTicket":null');
	});

	test("[REQ-14] a new registry goes to the folder that the project keeps its own in", async () => {
		const made: string[] = [];
		const table = (name: string, outside?: string): DocFile => ({ path: `${ROOT}/${outside ?? "docs/registries"}/${name}`, name, group: "registries", exists: true, ...(outside ? { outside } : {}) });
		const make = async (files: DocFile[]) => {
			quickPickHandler = () => "settings";
			await withDocs(files, (method, args) => (method === "create" ? (made.push(String(args[0])), null) : method === "read" ? Promise.reject(new Error("ENOENT: not there")) : null), async () => void (await viewDocs.newRegistry()));
		};
		await make([table("boxes.csv", "registry")]);
		await make([table("boxes.csv")]);
		expect(made).toEqual([`${ROOT}/registry/settings.csv`, `${ROOT}/docs/registries/settings.csv`]);
	});

	test("D14 [CTR-07][STATE-02][REQ-02][REQ-07][REQ-08][REQ-10][REQ-16]: RowMenu auto-closes on workspace switch and Docs menus + commands.ts doc pickers guard startRoot", () => {
		const rowMenuSrc = readSrc("src/view/panels/RowMenu.tsx");
		const rmHead = rowMenuSrc.slice(
			rowMenuSrc.indexOf("export function RowMenu() {"),
			rowMenuSrc.indexOf("<Show when={open()} keyed>"),
		);
		expect(rmHead).toContain("onWorkspaceFullReset");
		expect(rmHead).toContain("workspaceKey(ws)");
		expect(rmHead).toContain("finish(null, false)");

		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		for (const [startNeedle, endNeedle] of [
			["async function rowMenu(", "function ItemRow("],
			["async function headMenu(", "const folderOf ="],
			["const openBulkMenu = async (", "const panelCtx:"],
			["const askAgentToReconcile = () => {", "const filterCtrl = createDocsFilterController();"],
		] as const) {
			const s = docsSrc.indexOf(startNeedle);
			const e = docsSrc.indexOf(endNeedle, s);
			expect(s, `${startNeedle} exists`).toBeGreaterThan(-1);
			expect(e, `${endNeedle} exists`).toBeGreaterThan(s);
			const fn = docsSrc.slice(s, e);
			expect(fn, `${startNeedle} guards root switch`).toMatch(/sameWorkspace\((?:startRoot|root),|!== (?:startRoot|root)/);
		}
		// Tag onMenu guards sameWorkspace(startRoot, startWsKey, startEpoch) after chooseFromMenu
		const tagMenuStart = docsSrc.indexOf("const RENAME_TAG =");
		const tagMenuEnd = docsSrc.indexOf("</Row>", tagMenuStart);
		expect(docsSrc.slice(tagMenuStart - 200, tagMenuEnd)).toContain("sameWorkspace(startRoot, startWsKey, startEpoch)");

		// archiveAllDoneTickets & bulkArchive guard activeTicket clear and post-loop state/notify on root switch
		const archAll = docsSrc.slice(
			docsSrc.indexOf("async function archiveAllDoneTickets("),
			docsSrc.indexOf("async function rowMenu("),
		);
		expect(archAll).toMatch(/(?:state\.workspace\?\.root === root|sameWorkspace\(root,)[\s\S]*?!isWorkspaceSettingsReadOnly\(\)[\s\S]*?saveSetting\(\{ activeTicket: null \}/);
		expect(archAll.slice(archAll.lastIndexOf("if (archived) {") - 80, archAll.lastIndexOf("if (archived) {"))).toMatch(/sameWorkspace\(root,|!== root/);

		const bulkArch = docsSrc.slice(
			docsSrc.indexOf("const bulkArchive = async () => {"),
			docsSrc.indexOf("const focusedTicketPaths ="),
		);
		expect(bulkArch).toMatch(/(?:state\.workspace\?\.root === root|sameWorkspace\(root,)[\s\S]*?!isWorkspaceSettingsReadOnly\(\)[\s\S]*?saveSetting\(\{ activeTicket: null \}/);
		expect(bulkArch.slice(bulkArch.lastIndexOf("if (archivedOriginals.size)") - 80, bulkArch.lastIndexOf("if (archivedOriginals.size)"))).toMatch(/sameWorkspace\(root,|!== root/);

		// All 7 working-doc command pickers in commands.ts guard startRoot across quickPick/ask/choose
		const cmdSrc = readSrc("src/view/commands.ts");
		for (const [startNeedle, endNeedle] of [
			["async function renameTagCommand()", "async function promoteQuestionCommand()"],
			["async function promoteQuestionCommand()", "async function linkDocToTicketCommand()"],
			["async function archiveActiveTicketCommand()", "async function unarchiveTicketCommand()"],
			["async function unarchiveTicketCommand()", "async function setDocStatusCommand()"],
			["async function setDocStatusCommand()", "async function createOrAddTicketFolderCommand()"],
			["async function createOrAddTicketFolderCommand()", "async function openGoverningDocCommand()"],
			["async function openGoverningDocCommand()", "type R6ProjectDocsApi"],
		] as const) {
			const s = cmdSrc.indexOf(startNeedle);
			const e = cmdSrc.indexOf(endNeedle, s);
			expect(s, `${startNeedle} exists`).toBeGreaterThan(-1);
			expect(e, `${endNeedle} exists`).toBeGreaterThan(s);
			const fn = cmdSrc.slice(s, e);
			expect(fn, `${startNeedle} captures startRoot`).toContain("startRoot");
			expect(fn, `${startNeedle} guards sameCmdWorkspace(startRoot, startWsKey, startEpoch)`).toContain("sameCmdWorkspace(startRoot, startWsKey, startEpoch)");
		}
	});

	test("D15 [CTR-07][STATE-02][REQ-07][REQ-08]: flat trashTicket cancelled after workspace switch does NOT wipe new workspace activeTicket", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-1.md`;
		const flatTicket: DocFile = {
			path: ticketPath,
			name: "LIMS-1.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-1",
			title: "Shared Ticket Key",
			status: "open",
		};
		setState((s) => {
			s.settings.activeTicket = "LIMS-1";
		});
		flush();

		let saveSettingsCalls = 0;
		let sizesFired = false;

		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [flatTicket];
				if (method === "linksTo") return [];
				if (method === "namesIn") return [];
				if (method === "sizes") {
					sizesFired = true;
					// Workspace switches A -> B while trash confirmation / existence check runs; B rejects A's path -> `{}` -> fileExists returns false
					setState((s) => {
						s.workspace = {
							root: "/ws/switched-g",
							name: "switched-g",
							folders: [{ path: "/ws/switched-g", name: "switched-g", primary: true }],
						};
						s.settings.activeTicket = "LIMS-1";
					});
					flush();
					return {};
				}
				if (method === "read") throw new Error(`Outside workspace: ${String(args[0])}`);
				if (method === "saveSettings") {
					saveSettingsCalls++;
					return { ...state.settings, activeTicket: null };
				}
				return null;
			},
			async () => {
				await viewDocs.trashTicket(flatTicket);
			},
		);

		expect(sizesFired).toBe(true);
		expect(state.workspace?.root).toBe("/ws/switched-g");
		expect(saveSettingsCalls).toBe(0);
		expect(state.settings.activeTicket).toBe("LIMS-1");

		// Bundled P3 guards in projectDocs.ts: renameTagAcrossWorkspace post-loop, followPaths immediate return, setActiveTicket stale toast
		const pdSrc = readSrc("src/view/projectDocs.ts");
		const renameTag = pdSrc.slice(
			pdSrc.indexOf("export async function renameTagAcrossWorkspace("),
			pdSrc.indexOf("export async function setActiveTicket("),
		);
		expect(renameTag.slice(renameTag.lastIndexOf("if (changedCount)") - 90, renameTag.lastIndexOf("if (changedCount)"))).toContain("sameWorkspace(startRoot, startWsKey, startEpoch)");

		const setActive = pdSrc.slice(
			pdSrc.indexOf("export async function setActiveTicket("),
			pdSrc.indexOf("export async function pickActiveTicket("),
		);
		expect(setActive).toContain("startRoot");
		expect(setActive).toContain("sameWorkspace(startRoot, startWsKey, startEpoch)");

		const fp = pdSrc.slice(
			pdSrc.indexOf("async function followPaths("),
			pdSrc.indexOf("async function followPlanPaths("),
		);
		expect(fp).toContain("if (!sameWorkspace(wsRoot, startWsKey, startEpoch)) return;");
		expect(fp).not.toContain("if (before === null || !state.workspace || root() !== wsRoot) continue;");
	});
});

// =============================================================================
// 2. Pairwise Matrix 2 — PrimaryRO x WsSettingsRO x DocKind x HasFolder
// =============================================================================

describe("2. Pairwise Matrix 2 — Read-Only Primary & Action Gating [ERR-02][CTR-06][REQ-08][REQ-20][REQ-21]", () => {
	const MATRIX_2 = [
		{ primaryRO: false, wsSettingsRO: true, docKind: "catalog", hasFolder: false },
		{ primaryRO: true, wsSettingsRO: false, docKind: "spec", hasFolder: true },
		{ primaryRO: false, wsSettingsRO: true, docKind: "ticket", hasFolder: true },
		{ primaryRO: true, wsSettingsRO: false, docKind: "readme", hasFolder: false },
		{ primaryRO: false, wsSettingsRO: false, docKind: "ticket", hasFolder: false },
		{ primaryRO: true, wsSettingsRO: true, docKind: "readme", hasFolder: true },
		{ primaryRO: false, wsSettingsRO: true, docKind: "spec", hasFolder: false },
		{ primaryRO: true, wsSettingsRO: false, docKind: "catalog", hasFolder: true },
		{ primaryRO: false, wsSettingsRO: true, docKind: "readme", hasFolder: true },
		{ primaryRO: true, wsSettingsRO: true, docKind: "ticket", hasFolder: false },
	] as const;

	test.each(MATRIX_2)("row %#: %o", ({ primaryRO, wsSettingsRO, docKind, hasFolder }) => {
		// Multi-root workspace settings writability check via real state helpers
		const wsFile = wsSettingsRO ? undefined : "/ws/shared/lab.ssl-workspace";
		resetViewState({ readOnly: primaryRO, workspaceFile: wsFile });
		expect(isPrimaryReadOnly()).toBe(primaryRO);
		if (!wsSettingsRO) {
			expect(isWorkspaceSettingsReadOnly()).toBe(false);
		} else {
			expect(isWorkspaceSettingsReadOnly()).toBe(primaryRO);
		}

		// Bulk selectability contract (CTR-09): excludes project group and catalogs
		const doc: DocFile =
			docKind === "catalog"
				? { path: `${ROOT}/docs/tickets/INDEX.md`, name: "INDEX.md", group: "tickets", exists: true }
				: docKind === "readme"
					? { path: `${ROOT}/README.md`, name: "README.md", group: "project", exists: true }
					: docKind === "spec"
						? { path: `${ROOT}/docs/specs/rule.md`, name: "rule.md", group: "specs", exists: true }
						: {
								path: `${ROOT}/docs/tickets/LIMS-1.md`,
								name: "LIMS-1.md",
								group: "tickets",
								exists: true,
								ticket: "LIMS-1",
								...(hasFolder ? { ticketFolder: `${ROOT}/docs/tickets/LIMS-1` } : {}),
							};
		expect(docsPanel.isBulkSelectable(doc)).toBe(docKind === "ticket" || docKind === "spec");
	});
});

// =============================================================================
// 3. Live Headless View Workflows (setStatus, closeout, activeTicket, useProject/Audit, manifest race)
// =============================================================================

describe("3. Live Headless View Workflows [REQ-07][REQ-08][REQ-12][REQ-14][REQ-17][REQ-18][REQ-19][KNOB-02][KNOB-08][CTR-04][CTR-07][STATE-02][STATE-03][ERR-10]", () => {
	test("[CTR-04][REQ-12][ERR-03]: setStatus edits live open model via applyText + save(format:false), stamps answered: on questions, and returns boolean", async () => {
		const qPath = `${ROOT}/docs/knowledge/questions/q1.md`;
		const qDoc: DocFile = {
			path: qPath,
			name: "questions/q1.md",
			group: "knowledge",
			kind: "questions",
			exists: true,
			status: "open",
		};
		const orig = "---\ntitle: Holiday cutoff\nstatus: open\n---\n\n# Holiday cutoff\n";
		const savedWrites: { path: string; text: string }[] = [];
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [qDoc];
				if (method === "read") return { binary: false, text: orig, mtime: 1000, encoding: "utf-8", bom: false };
				if (method === "stat") return { mtime: 1000, size: orig.length };
				if (method === "write") {
					savedWrites.push({ path: String(args[0]), text: String(args[1]) });
					return { mtime: 1234 };
				}
				if (method === "historyKeep") return null;
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await openFile(qPath);
					const live = documents.get(canonical(qPath));
					expect(live && !live.binary).toBe(true);
					const ok = await viewDocs.setStatus(qPath, "answered");
					expect(ok).toBe(true);
					const after = live && !live.binary ? live.model.getValue() : "";
					expect(after).toContain("status: answered");
					expect(after).toMatch(/answered: \d{4}-\d{2}-\d{2}/);
					expect(savedWrites).toHaveLength(1);

					// Non-Markdown file returns false cleanly
					expect(await viewDocs.setStatus(`${ROOT}/docs/registries/files.csv`, "done")).toBe(false);
				} finally {
					stop?.();
				}
			},
		);
	});

	test("[REQ-07][STATE-03][CTR-02]: closeoutTicket happy path marks done, records STATE.md, clears activeTicket, and checks fresh docs without rewriting INDEX.md", async () => {
		const ticketPath = `${ROOT}/docs/tickets/LIMS-55.md`;
		const statePath = `${ROOT}/docs/STATE.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-55.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-55",
			title: "Turnaround rule",
			status: "in progress",
		};
		const staleCat: DocFile = {
			path: `${ROOT}/docs/tickets/INDEX.md`,
			name: "INDEX.md",
			group: "tickets",
			exists: true,
			catalog: { area: "tickets", stale: true },
		};
		const disk = new Map<string, string>([
			[ticketPath, "---\nticket: LIMS-55\ntitle: Turnaround rule\nstatus: in progress\n---\n\n# LIMS-55: Turnaround rule\n"],
			[statePath, "# Project State\n\n## Completed\n\n"],
		]);
		setState((s) => {
			s.settings = { ...s.settings, activeTicket: "LIMS-55" };
		});
		flush();

		chooseHandler = async () => "Mark done & record in STATE.md";
		askHandler = async () => "LIMS-55: Turnaround rule delivered";
		let clearedActive = false;

		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc, staleCat];
				if (method === "read") {
					const p = String(args[0]);
					if (!disk.has(p)) throw new Error("ENOENT");
					return { binary: false, text: disk.get(p)! };
				}
				if (method === "write") {
					disk.set(String(args[0]), String(args[1]));
					return { mtime: 2000 };
				}
				if (method === "historyKeep") return null;
				if (method === "saveSettings") {
					const patch = args[1] as Record<string, unknown>;
					if (patch.activeTicket === null) clearedActive = true;
					return { ...state.settings, activeTicket: "" };
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.closeoutTicket(ticketPath, "LIMS-55");
				} finally {
					stop?.();
				}
			},
		);

		expect(disk.get(ticketPath)).toContain("status: done");
		expect(disk.get(statePath)).toContain("LIMS-55: Turnaround rule delivered");
		expect(clearedActive).toBe(true);
		// ADR 0031: INDEX.md was NEVER written; instead toast offers "Update catalogs" action
		expect(disk.has(staleCat.path)).toBe(false);
		expect(state.messages.some((m) => m.text.includes("Closed out LIMS-55") && m.action?.label === "Update catalogs")).toBe(true);
	});

	test("[REQ-07]: closing out a ticket ticked and not saved yet counts the ticks, and leaves it done on disk", async () => {
		resetViewState({});
		const ticketPath = `${ROOT}/docs/tickets/LIMS-56.md`;
		const key = canonical(ticketPath);
		const saved = "---\nticket: LIMS-56\nstatus: To Do\n---\n\n# LIMS-56: Days off\n\n- [ ] It holds\n";
		const disk = new Map<string, string>([[ticketPath, saved], [`${ROOT}/docs/STATE.md`, "# Project State\n\n## Completed\n\n"]]);
		const model = createFakeModel(saved.replace("[ ]", "[x]"), "markdown", makeUri("file", ticketPath));
		documents.set(key, { path: key, binary: false, model: model as any, savedText: saved, mtime: 1, encoding: "utf8", eol: "\n" } as any);
		setState((s) => { s.dirty = { [key]: true }; });
		flush();
		let asked = "";
		chooseHandler = async (title: string) => ((asked = title), "Mark done & record in STATE.md");
		askHandler = async () => "Days off count";
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [{ path: ticketPath, name: "LIMS-56.md", group: "tickets", exists: true, ticket: "LIMS-56", title: "Days off", status: "To Do", tasks: { done: 0, total: 1 } }];
				if (method === "read") return { binary: false, text: disk.get(String(args[0])) ?? "" };
				if (method === "write") return disk.set(String(args[0]), String(args[1])), { mtime: 2000 };
				if (method === "saveSettings") return state.settings;
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				const stop = createRoot((dispose) => (useProject(), dispose));
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.closeoutTicket(ticketPath, "LIMS-56");
				} finally {
					stop();
					documents.delete(key);
				}
			},
		);
		expect(asked).not.toContain("0/1");
		expect(disk.get(ticketPath)).toContain("- [x] It holds");
		expect(disk.get(ticketPath)).toMatch(/status: done/i);
	});

	test("[REQ-08][KNOB-02][ERR-02]: setActiveTicket succeeds when Primary is RO but multi-root .ssl-workspace file is writable", async () => {
		resetViewState({ readOnly: true, workspaceFile: "/ws/shared/lab.ssl-workspace" });
		expect(isPrimaryReadOnly()).toBe(true);
		expect(isWorkspaceSettingsReadOnly()).toBe(false);

		let savedKey: unknown = null;
		await withMockBackend(
			(method, args) => {
				if (method === "saveSettings") {
					savedKey = (args[1] as any)?.activeTicket;
					return { ...state.settings, activeTicket: String(savedKey ?? "") };
				}
				return {};
			},
			async () => {
				await viewDocs.setActiveTicket("LIMS-77");
			},
		);
		expect(savedKey).toBe("LIMS-77");
		expect(state.mentioned).toContain("Active ticket set to LIMS-77");
	});

	test("[STATE-02][CTR-07][KNOB-08]: useProject & useDocAudit cancel stale loads on root switch and docs.lastApprover persists", async () => {
		remember("docs.lastApprover", "QA Lead");
		expect(recall("docs.lastApprover")).toBe("QA Lead");

		let docsCall = 0;
		await withMockBackend(
			async (method) => {
				if (method === "docs") {
					docsCall++;
					if (docsCall === 1) {
						await new Promise((r) => setTimeout(r, 80));
						return [{ path: `${ROOT}/docs/stale.md`, name: "stale.md", group: "docs", exists: true }];
					}
					return [{ path: "/ws/other/docs/fresh.md", name: "fresh.md", group: "docs", exists: true }];
				}
				if (method === "docAudit") return { unusedAttachments: [], openTasks: [], issues: [] };
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
					useDocAudit();
				});
				// Switch workspace root while first debounced fetch is in-flight!
				await new Promise((r) => setTimeout(r, 180));
				setState((s) => {
					s.workspace = {
						root: "/ws/other",
						name: "other",
						folders: [{ path: "/ws/other", name: "other", primary: true }],
					};
				});
				flush();
				await new Promise((r) => setTimeout(r, 320));
				try {
					expect(docs().some((d) => d.name === "stale.md")).toBe(false);
					expect(docs().some((d) => d.name === "fresh.md")).toBe(true);
					expect(docAuditData()).not.toBeUndefined();
				} finally {
					stop?.();
				}
			},
		);
	});

	test("[REQ-14][KNOB-12][ERR-10]: updateManifest aborts cleanly if files.csv changed on disk while drift prompt stood open", async () => {
		const filesCsvPath = `${ROOT}/docs/registries/files.csv`;
		const initialCsv = "path,kind,size,sha256,status,note\nsrc/calc.ssl,ssl,10,oldhash,verified,QA\n";
		let diskCsv = initialCsv;
		const writes: string[] = [];

		chooseHandler = async () => {
			// Concurrent external edit while confirmation modal is open!
			diskCsv = `${initialCsv}src/other.ssl,ssl,20,otherhash,found,\n`;
			return "Mark changed";
		};

		await withMockBackend(
			(method, args) => {
				if (method === "docs") {
					return [{ path: filesCsvPath, name: "files.csv", group: "registries", exists: true }];
				}
				if (method === "manifest") {
					return [{ path: "src/calc.ssl", kind: "ssl", size: 12, sha256: "newhash" }];
				}
				if (method === "read") {
					if (String(args[0]) === filesCsvPath) return { binary: false, text: diskCsv };
					throw new Error("ENOENT");
				}
				if (method === "write") {
					writes.push(String(args[0]));
					return { mtime: 3000 };
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.updateManifest();
				} finally {
					stop?.();
				}
			},
		);
		// Must NOT overwrite the concurrently modified files.csv!
		expect(writes).toEqual([]);
		expect(state.messages.some((m) => m.kind === "error" || /changed while/i.test(m.text))).toBe(true);
	});

	test("[REQ-17][STATE-06][ERR-09]: archiveTicket rolls back Layout 2 primary move if sibling folder rename fails, and followRename updates Markdown/wikilink refs", async () => {
		const ticketFile: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-81.md`,
			name: "LIMS-81.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-81",
			title: "Sibling Rollback",
			status: "done",
			ticketFolder: `${ROOT}/docs/tickets/LIMS-81`,
		};
		const renameCalls: [string, string][] = [];
		chooseHandler = async () => "Archive";
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketFile];
				if (method === "list") return [];
				if (method === "rename") {
					const from = String(args[0]);
					const to = String(args[1]);
					renameCalls.push([from, to]);
					// Fail on sibling folder move; rollback must move primary back!
					if (from === `${ROOT}/docs/tickets/LIMS-81` && to.includes("/archive/")) {
						throw new Error("EBUSY sibling folder locked");
					}
					return null;
				}
				return null;
			},
			async () => {
				const { createRoot } = await import("solid-js");
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 220));
				try {
					await viewDocs.archiveTicket(ticketFile);
				} finally {
					stop?.();
				}
			},
		);

		// Primary moved to archive, sibling failed, and primary was rolled back atomically!
		expect(renameCalls).toEqual([
			[`${ROOT}/docs/tickets/LIMS-81.md`, `${ROOT}/docs/tickets/archive/LIMS-81.md`],
			[`${ROOT}/docs/tickets/LIMS-81`, `${ROOT}/docs/tickets/archive/LIMS-81`],
			[`${ROOT}/docs/tickets/archive/LIMS-81.md`, `${ROOT}/docs/tickets/LIMS-81.md`],
		]);

		// followRename behavioral link rewrite (REQ-17 / STATE-06)
		const { fileLinks } = await import("../src/shared/docLinks");
		const { namePlaces } = await import("../src/shared/namedLinks");
		const oldPath = `${ROOT}/docs/specs/old-rule.md`;
		const newPath = `${ROOT}/docs/specs/new-rule.md`;
		const refPath = `${ROOT}/docs/tickets/LIMS-82.md`;
		const refLine = "See [Rule](../specs/old-rule.md) and [[old-rule]].";
		const refText = `---\nticket: LIMS-82\n---\n\n${refLine}\n`;
		const disk = new Map<string, string>([
			[refPath, refText],
			[newPath, "---\ntitle: Rule\n---\n# Rule\n"],
		]);
		const beforeDocs: DocFile[] = [
			{ path: oldPath, name: "old-rule.md", group: "specs", exists: true, title: "Rule" },
			{ path: refPath, name: "LIMS-82.md", group: "tickets", exists: true, ticket: "LIMS-82" },
		];
		const afterDocs: DocFile[] = [
			{ path: newPath, name: "new-rule.md", group: "specs", exists: true, title: "Rule" },
			{ path: refPath, name: "LIMS-82.md", group: "tickets", exists: true, ticket: "LIMS-82" },
		];
		chooseHandler = async (_p, opts) => opts?.[0] ?? null;
		await withMockBackend(
			(method, args) => {
				if (method === "linksTo") {
					const cur = disk.get(refPath) ?? "";
					return fileLinks(cur).map((l) => ({ path: refPath, line: l.line, column: l.column, href: l.href, rest: "", from: "doc" }));
				}
				if (method === "namesIn") {
					const cur = disk.get(refPath) ?? "";
					return namePlaces(cur).map((n) => ({ path: refPath, line: n.line, column: n.column, name: n.name }));
				}
				if (method === "read") {
					const p = String(args[0]);
					if (!disk.has(p)) throw new Error("ENOENT");
					return { binary: false, text: disk.get(p)! };
				}
				if (method === "write") {
					disk.set(String(args[0]), String(args[1]));
					return { mtime: 4000 };
				}
				if (method === "docs") return afterDocs;
				return null;
			},
			async () => {
				await viewDocs.followRename(oldPath, newPath, beforeDocs);
			},
		);
		expect(disk.get(refPath)).toContain("../specs/new-rule.md");
		expect(disk.get(refPath)).toContain("[[new-rule]]");
	});
});

// =============================================================================
// 4. Seeded View FSM — Multi-Select, Fold Persistence, RowMoves & RowMenu Clamping
// =============================================================================

describe("4. Seeded View FSM — Multi-Select, Fold State, RowMoves & RowMenu [REQ-02][REQ-15][REQ-16][KNOB-06][KNOB-07][CTR-09][CTR-10][STATE-05][STATE-09]", () => {
	test("35 seeded deterministic steps preserve multi-select pruning, fold round-trip, tree navigation, and menu viewport clamping", () => {
		let seed = 20261204;
		const rand = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed / 0x1_0000_0000;
		};

		const allSelectable = Array.from({ length: 8 }, (_, i) => `${ROOT}/docs/tickets/LIMS-${i + 1}.md`);
		let folded: string[] = [];
		let selected = new Set<string>();
		let anchor: string | null = null;

		for (let step = 0; step < 35; step++) {
			const op = Math.floor(rand() * 5);
			const drawn = allSelectable.filter((_, i) => !folded.includes(`group:${i % 2}`));

			if (op === 0) {
				// Toggle group fold and verify JSON serialization round-trip (KNOB-07)
				const g = `group:${step % 2}`;
				folded = withFold(folded, g, !folded.includes(g));
				expect(foldedFrom(JSON.stringify(folded))).toEqual(folded);
			} else if (op === 1 && drawn.length > 0) {
				// Ctrl-click toggle
				const target = drawn[Math.floor(rand() * drawn.length)]!;
				const res = applyMultiSelectClick(selected, drawn, anchor, target, { ctrl: true, shift: false });
				selected = res.selected;
				anchor = res.anchor;
			} else if (op === 2 && drawn.length > 0) {
				// Shift-click range
				const target = drawn[Math.floor(rand() * drawn.length)]!;
				const res = applyMultiSelectClick(selected, drawn, anchor, target, { ctrl: false, shift: true });
				selected = res.selected;
				anchor = res.anchor;
			} else if (op === 3) {
				// drawnSelectable & selectionSaid invariants
				const visibleSel = docsPanel.drawnSelectable(allSelectable, drawn);
				expect(visibleSel.every((p) => drawn.includes(p))).toBe(true);
				const notShown = [...selected].filter((p) => !drawn.includes(p)).length;
				const label = docsPanel.selectionSaid(selected.size, notShown);
				if (notShown > 0) expect(label).toContain(`${notShown} of them not shown`);
				else expect(label).toBe(`${selected.size} selected`);
			} else {
				// Escape clears selection
				selected = new Set<string>();
				anchor = null;
			}
			// Every selected item MUST belong to selectable set
			for (const p of selected) expect(allSelectable).toContain(p);
		}

		// RowMoves keyboard tree navigation & typeAhead (STATE-09)
		expect(moveIndex(5, 0, "ArrowUp", { wrap: true })).toBe(4);
		expect(moveIndex(5, 0, "End")).toBe(4);
		expect(treeStep([{ level: 0, expanded: false }, { level: 1 }], 0, "ArrowRight")).toEqual({ toggle: true, index: 0 });
		expect(treeStep([{ level: 0, expanded: true }, { level: 1 }], 1, "ArrowLeft")).toEqual({ toggle: false, index: 0 });
		expect(typeAhead(["Project Overview", "Agent Instructions", "Turnaround Spec"], 0, "turn")).toBe(2);

		// RowMenu entry normalization & viewport clamping/flipping near bottom-right corner (STATE-09)
		const norm = normalizeMenuEntries(["separator", "Open", "separator", "separator", { label: "Sub", children: ["A"] }, "separator"]);
		expect(norm[0]).not.toBe("separator");
		expect(norm.at(-1)).not.toBe("separator");
		const placed = placeMenu({ x: 710, y: 790 }, { width: 220, height: 240 }, { width: 720, height: 800 });
		expect(placed.left).toBeGreaterThanOrEqual(8);
		expect(placed.left + 220).toBeLessThanOrEqual(720);
		expect(placed.top).toBeGreaterThanOrEqual(8);
		expect(placed.top + 240).toBeLessThanOrEqual(800);
		const sub = placeSubmenu({ left: 500, right: 710, top: 600, bottom: 630 }, { width: 200, height: 180 }, { width: 720, height: 800 });
		expect(sub.left).toBeLessThan(500); // flipped left near right viewport edge
	});
});

// =============================================================================
// 5. View Source-Invariant Contracts (docCheck, rename/archive, XSS, RowMenu)
// =============================================================================

describe("5. View Source-Invariant Contracts [REQ-17][REQ-18][CTR-08][CTR-10][CTR-12][STATE-06][STATE-09][ERR-09][ERR-12]", () => {
	test("docCheck, projectDocs, Docs, Rows, and RowMenu preserve all structural safety contracts", () => {
		const docCheckSrc = readSrc("src/view/docCheck.ts");
		expect(docCheckSrc).toContain("trackDoc");
		expect(docCheckSrc).toContain("trackJson");
		expect(docCheckSrc).toContain("trackToml");
		expect(docCheckSrc).toContain("trackXml");
		expect(docCheckSrc).toContain("backend.tomlProblem");

		const pdSrc = readSrc("src/view/projectDocs.ts");
		expect(pdSrc).toContain("sanitizeRendered");
		expect(pdSrc).toContain("sanitizeMermaidSvg");
		expect(pdSrc).not.toContain("DOMPurify.sanitize");
		expect(pdSrc).toContain("export async function followRename(");
		expect(pdSrc).toContain("export async function renameHeadingAcrossWorkspace(");
		expect(pdSrc).toContain("export async function renameTagAcrossWorkspace(");
		expect(pdSrc).toContain("export async function archiveTicket(");
		expect(pdSrc).toContain("export async function unarchiveTicket(");
		expect(pdSrc).toContain("export async function renameTicket(");

		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		expect(docsSrc).toContain("if (!isActiveWorkDoc(d)) return false;");
		expect(docsSrc).toContain("<FilterBox");
		expect(docsSrc).toContain("<DocMark");
		expect(isActiveWorkDoc({ path: `${ROOT}/README.md`, name: "README.md", group: "project" })).toBe(false);

		const rowMenuSrc = readSrc("src/view/panels/RowMenu.tsx");
		expect(rowMenuSrc).toContain("placeMenu(");
		expect(rowMenuSrc).toContain("placeSubmenu(");
		expect(rowMenuSrc).toContain('"resize"');
	});
});

// =============================================================================
// 6. Cycle 2 Solid 2.0.3 Live Mounts, Reactivity, Nested-RO, MenuBar & Async Ratchets
// =============================================================================

describe("6. Cycle 2 Solid 2.0.3 Live Mounts, Reactivity, Nested-RO, MenuBar & Async Ratchets", () => {
	test("C2-D12 [REQ-02][REQ-04][STATE-02][STATE-09]: real Solid 2.0.3 createRoot mounts of Docs, RowMenu, FileMark, DocMark, useProject, and useDocAudit emit zero Solid dev diagnostics", async () => {
		const warnings: string[] = [];
		const errors: string[] = [];
		const origWarn = console.warn;
		const origErr = console.error;
		console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
		console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
		try {
			await withMockBackend(
				(method) => {
					if (method === "docs") {
						return [
							{ path: `${ROOT}/README.md`, name: "README.md", group: "project", exists: true, title: "Lab Project" },
							{ path: `${ROOT}/docs/tickets/LIMS-10.md`, name: "LIMS-10.md", group: "tickets", exists: true, ticket: "LIMS-10", title: "Sample Routing", status: "in progress", tags: ["lims"] },
						];
					}
					if (method === "docsTruncated") return [];
					if (method === "docAudit") return { issues: [], unusedAttachments: [], openTasks: [], staleDocs: [] };
					if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, problems: [] };
					return null;
				},
				async () => {
					let disposeAll: (() => void) | undefined;
					createRoot((dispose) => {
						disposeAll = dispose;
						useProject();
						useDocAudit();
						docsPanel.Docs();
						RowMenu();
						FileMark({ name: "main.ssl" });
						DocMark({ file: { path: `${ROOT}/docs/tickets/LIMS-10.md`, name: "LIMS-10.md", group: "tickets", exists: true } as DocFile });
					});
					try {
						flush();
						await new Promise((r) => setTimeout(r, 220));
						setState((s) => {
							s.treeVersion += 1;
							s.settings.templatesFolder = "custom-tpl";
						});
						flush();
						await new Promise((r) => setTimeout(r, 220));
					} finally {
						disposeAll?.();
					}
				},
			);
		} finally {
			console.warn = origWarn;
			console.error = origErr;
		}
		expect(warnings).toEqual([]);
		expect(errors).toEqual([]);
	});

	test("C2-D2 [KNOB-03][STATE-02][REQ-02][ERR-02]: useProject() and Docs docsTruncated react immediately to state.settings.templatesFolder changes, and custom templatesFolder drives RO gating", async () => {
		let docsCalls = 0;
		let truncCalls = 0;
		await withMockBackend(
			(method) => {
				if (method === "docs") {
					docsCalls++;
					return [];
				}
				if (method === "docsTruncated") {
					truncCalls++;
					return [];
				}
				return null;
			},
			async () => {
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
					docsPanel.Docs();
				});
				try {
					flush();
					await new Promise((r) => setTimeout(r, 220));
					const baseDocs = docsCalls;
					const baseTrunc = truncCalls;
					expect(baseDocs).toBeGreaterThanOrEqual(1);
					expect(baseTrunc).toBeGreaterThanOrEqual(1);

					setState((s) => {
						s.settings.templatesFolder = "custom-tpl";
					});
					flush();
					await new Promise((r) => setTimeout(r, 220));
					expect(docsCalls).toBeGreaterThan(baseDocs);
					expect(truncCalls).toBeGreaterThan(baseTrunc);
				} finally {
					stop?.();
				}
			},
		);

		// Custom templatesFolder inside a nested RO subfolder hides "Customize templates…" even when default docs/templates is writable
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/locked-tpl`, name: "locked-tpl", readOnly: true },
				],
			};
			s.settings.templatesFolder = "locked-tpl";
		});
		flush();
		const labelsLocked = docsPanel
			.buildDocsHeaderMenuItems()
			.filter((e): e is { label: string; run: () => void } => e !== "separator")
			.map((e) => e.label);
		expect(labelsLocked).not.toContain("Customize templates…");

		setState((s) => {
			s.settings.templatesFolder = "writable-tpl";
		});
		flush();
		const labelsWritable = docsPanel
			.buildDocsHeaderMenuItems()
			.filter((e): e is { label: string; run: () => void } => e !== "separator")
			.map((e) => e.label);
		expect(labelsWritable).toContain("Customize templates…");
	});

	test("C2-D3 [REQ-02][REQ-15][KNOB-06][STATE-05][CTR-07]: Docs filter state resets on full workspace switch (even with same Primary root), preserves on live mutation, and auto-clears deleted activeTag", async () => {
		let curDocs: DocFile[] = [
			{ path: `${ROOT}/docs/tickets/LIMS-1.md`, name: "LIMS-1.md", group: "tickets", exists: true, ticket: "LIMS-1", status: "open", release: "v2.1, v2.0", tags: ["lims", "urgent"] },
		];
		let truncResponse: { folder: string; limit: number; total: number }[] = [{ folder: "docs", limit: 500, total: 505 }];
		await withMockBackend(
			(method) => {
				if (method === "docs") return curDocs;
				if (method === "docsTruncated") return truncResponse;
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, problems: [] };
				if (method === "project") return { ...BASE_PROJECT };
				return null;
			},
			async () => {
				const wsAB = {
					id: "ws-ab",
					root: ROOT,
					name: "proj + b",
					folders: [
						{ path: ROOT, name: "proj", primary: true },
						{ path: "/ws/b", name: "b" },
					],
				};
				setState((s) => {
					s.workspace = structuredClone(wsAB);
				});
				flush();

				let stop: (() => void) | undefined;
				let ctrl!: ReturnType<typeof docsPanel.createDocsFilterController>;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
					ctrl = docsPanel.createDocsFilterController();
				});
				try {
					flush();
					await new Promise((r) => setTimeout(r, 220));
					expect(docs().length).toBe(1);
					// One ticket for two releases: the filter offers each of them.
					expect(ctrl.releases()).toEqual(["v2.0", "v2.1"]);

					ctrl.setFilter("sample");
					ctrl.setMode("active");
					ctrl.setReleaseFilter("v2.0");
					ctrl.setActiveTag("lims");
					ctrl.setSelectedPaths(new Set([`${ROOT}/docs/tickets/LIMS-1.md`]));
					ctrl.setAnchorPath(`${ROOT}/docs/tickets/LIMS-1.md`);
					flush();
					expect(ctrl.filter()).toBe("sample");
					expect(ctrl.mode()).toBe("active");
					expect(ctrl.activeTag()).toBe("lims");
					expect(ctrl.releaseFilter()).toBe("v2.0");

					// 1. Live multi-root mutation (`reason: "mutation"` adding secondary folder): MUST preserve active UI filters!
					const wsABD = {
						...wsAB,
						folders: [...wsAB.folders, { path: "/ws/d", name: "d" }],
					};
					await handleRemoteWorkspaceChange(wsABD, "mutation");
					flush();
					expect(ctrl.filter()).toBe("sample");
					expect(ctrl.mode()).toBe("active");
					expect(ctrl.activeTag()).toBe("lims");
					expect(ctrl.releaseFilter()).toBe("v2.0");

					// 2. Removing the last document carrying `activeTag` auto-clears `activeTag` cleanly (never stranded empty)
					curDocs = [
						{ path: `${ROOT}/docs/tickets/LIMS-1.md`, name: "LIMS-1.md", group: "tickets", exists: true, ticket: "LIMS-1", status: "open", release: "v2.0", tags: ["urgent"] },
					];
					setState((s) => {
						s.treeVersion += 1;
					});
					flush();
					await new Promise((r) => setTimeout(r, 220));
					flush();
					expect(ctrl.activeTag()).toBeNull();

					// Re-arm activeTag & filter before full workspace reset keeping the SAME Primary root `[A, B] -> [A, C]`
					ctrl.setFilter("keep-me-cleared");
					ctrl.setMode("problems");
					ctrl.setActiveTag("urgent");
					ctrl.setSelectedPaths(new Set([`${ROOT}/docs/tickets/LIMS-1.md`]));
					flush();

					const wsAC = {
						id: "ws-ac",
						root: ROOT,
						name: "proj + c",
						folders: [
							{ path: ROOT, name: "proj", primary: true },
							{ path: "/ws/c", name: "c" },
						],
					};
					truncResponse = [];
					await handleRemoteWorkspaceChange(wsAC, "reset");
					flush();
					expect(ctrl.filter()).toBe("");
					expect(ctrl.filterBox.shown()).toBe(false);
					expect(ctrl.mode()).toBe("all");
					expect(ctrl.activeTag()).toBeNull();
					expect(ctrl.releaseFilter()).toBe("");
					expect(ctrl.selectedPaths().size).toBe(0);
					expect(ctrl.getAnchorPath()).toBeNull();
					expect(ctrl.truncated()).toEqual([]);
				} finally {
					stop?.();
				}
			},
		);
	});

	test("C2-D4 [ERR-02][CTR-06][REQ-02][REQ-10][REQ-16][REQ-20][REQ-21]: nested Read-Only subfolders inside writable Primary accurately gate header menu, catalog Update, desktop exports, schema SQL, and archive counts", () => {
		// Case 1: Only `docs/` is nested-RO; `design/` and `schema/` remain writable
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs`, name: "docs", readOnly: true },
				],
			};
		});
		flush();
		const labelsDesktop = docsPanel
			.buildDocsHeaderMenuItems()
			.filter((e): e is { label: string; run: () => void } => e !== "separator")
			.map((e) => e.label);
		// Writable design/ and schema/ stay available!
		expect(labelsDesktop).toContain("New plan…");
		expect(labelsDesktop).toContain("Generate table doc from SQL…");
		expect(labelsDesktop).toContain("Update catalogs");
		expect(labelsDesktop).toContain("Release Readiness…");
		// Nested-RO docs/ items are hidden (including C3-P5-3 Project state… which writes docs/STATE.md)
		expect(labelsDesktop).not.toContain("New ticket…");
		expect(labelsDesktop).not.toContain("New document…");
		expect(labelsDesktop).not.toContain("Project state…");
		// An export goes where the person says, so that docs/exports is locked does not take it away (ADR 0092).
		expect(labelsDesktop).toContain("Export Release Bundle…");
		expect(labelsDesktop).toContain("Export Traceability Matrix (RTM)…");

		// Catalog Update helper stays true when a stale catalog sits in writable `schema/` even though `docs/` is RO
		expect(
			docsPanel.canUpdateCatalogIssues([
				{ level: "warn", path: `${ROOT}/docs/INDEX.md`, text: "stale docs", fix: { kind: "catalogs" } },
				{ level: "warn", path: `${ROOT}/schema/INDEX.md`, text: "stale schema", fix: { kind: "catalogs" } },
			]),
		).toBe(true);
		expect(
			docsPanel.canUpdateCatalogIssues([
				{ level: "warn", path: `${ROOT}/docs/INDEX.md`, text: "stale docs", fix: { kind: "catalogs" } },
			]),
		).toBe(false);

		// Case 2: Only `schema/database` is nested-RO -> hides "Generate table doc from SQL…" while keeping other schema kinds
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/schema/database`, name: "database", readOnly: true },
				],
			};
		});
		flush();
		const labelsSchemaDbRo = docsPanel
			.buildDocsHeaderMenuItems()
			.filter((e): e is { label: string; run: () => void } => e !== "separator")
			.map((e) => e.label);
		expect(labelsSchemaDbRo).not.toContain("Generate table doc from SQL…");
		expect(labelsSchemaDbRo).toContain("New ticket…");
		expect(labelsSchemaDbRo).toContain("Project state…");

		// Case 3: Only `docs/tickets/archive` is nested-RO -> hasArchivableDoneTickets === false & countArchivableDocs excludes tickets (but keeps writable spec)
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/tickets/archive`, name: "archive", readOnly: true },
				],
			};
		});
		flush();
		const doneTicket: DocFile = { path: `${ROOT}/docs/tickets/LIMS-9.md`, name: "LIMS-9.md", group: "tickets", exists: true, ticket: "LIMS-9", status: "done" };
		const activeSpec: DocFile = { path: `${ROOT}/docs/specs/due.md`, name: "due.md", group: "specs", exists: true, status: "draft" };
		expect(docsPanel.hasArchivableDoneTickets([doneTicket])).toBe(false);
		expect(docsPanel.countArchivableDocs([doneTicket])).toBe(0);
		expect(docsPanel.countArchivableDocs([doneTicket, activeSpec])).toBe(1);
	});

	test("C2-D5 [ERR-02][CTR-06][REQ-07][REQ-19][REQ-20][REQ-21]: MenuBar itemsOf disables active-file, Primary, and nested-RO Working Docs mutating commands while preserving read-only-safe actions", () => {
		const flattenMenu = (entries: ReturnType<typeof itemsOf>) => {
			const map = new Map<string, { label: string; why?: string }>();
			const walk = (list: ReturnType<typeof itemsOf>) => {
				for (const item of list) {
					if (item === "separator") continue;
					if (item.kind === "submenu") walk(item.children);
					else map.set(item.label, { label: item.label, why: item.why });
				}
			};
			walk(entries);
			return map;
		};
		const fileMenu = MENU_BAR.find((m) => m.name === "File")!;
		const editMenu = MENU_BAR.find((m) => m.name === "Edit")!;

		// 1. Open active Markdown doc inside a nested RO folder while Primary is writable
		const roDocPath = `${ROOT}/docs/specs/locked.md`;
		const uri = makeUri("file", roDocPath);
		const model = createFakeModel("---\ntitle: Locked\n---\n\n# Locked\n", "markdown", uri);
		const key = canonical(roDocPath);
		documents.set(key, { path: key, binary: false, model: model as any, savedText: model.getValue(), mtime: 1, encoding: "utf8", eol: "\n" } as any);
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/specs`, name: "specs", readOnly: true },
				],
			};
			s.groups = [{ tabs: [key], active: key }];
			s.activeGroup = 0;
			s.centerView = "editors";
		});
		flush();

		const nestedItems = flattenMenu([...itemsOf(fileMenu.entries, null), ...itemsOf(editMenu.entries, null)]);
		expect(nestedItems.get("Set document status…")?.why).toContain("read-only");
		expect(nestedItems.get("Record document approval…")?.why).toContain("read-only");
		expect(nestedItems.get("Link document to ticket…")?.why).toContain("read-only");
		expect(nestedItems.get("New spec…")?.why).toContain("read-only");
		// Unrelated writable areas stay enabled!
		expect(nestedItems.get("New ticket…")?.why).toBe("");
		expect(nestedItems.get("New plan…")?.why).toBe("");

		// 2. Primary folder Read-Only: EVERY Primary mutator & Word export disabled; Readiness, Print, Copy HTML/Jira stay enabled!
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [{ path: ROOT, name: "proj", primary: true, readOnly: true }],
			};
		});
		flush();
		const primaryRoItems = flattenMenu([...itemsOf(fileMenu.entries, null), ...itemsOf(editMenu.entries, null)]);
		for (const label of [
			"New ticket…",
			"New spec…",
			"New plan…",
			"New note from template…",
			"New decision…",
			"New question…",
			"New table…",
			"Import tickets…",
			"Import Word / HTML doc…",
			"Import Mermaid flowchart as Plan…",
			"Generate table doc from SQL…",
			"Generate Mermaid ER diagram…",
			"Generate test execution protocol…",
			"Close out active ticket…",
			"Update catalogs",
			"Onboard existing workspace…",
			"Rename tag across workspace…",
			"Export as Word (.docx)…",
		]) {
			expect(primaryRoItems.get(label)?.why, `Primary RO disables "${label}"`).toMatch(/read-only/i);
		}
		for (const safeLabel of ["Release readiness overview…", "Print / Save as PDF…", "Copy as Jira / Confluence markup", "Copy as HTML"]) {
			expect(primaryRoItems.get(safeLabel)?.why, `Primary RO keeps "${safeLabel}" enabled`).toBe("");
		}
	});

	test("C2-D8 [REQ-17][ERR-02][CTR-07][STATE-06]: followRename skips Read-Only referrers without emitting false 'changed since' errors and aborts on workspaceKey switch", async () => {
		const fromPath = `${ROOT}/docs/specs/old.md`;
		const toPath = `${ROOT}/docs/specs/new.md`;
		const writableRef = `${ROOT}/docs/guide.md`;
		const roRef = `${ROOT}/locked/ref.md`;

		setState((s) => {
			s.workspace = {
				id: "ws-follow-1",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/locked`, name: "locked", readOnly: true },
				],
			};
		});
		flush();

		const prompts: string[] = [];
		const writes: { path: string; text: string }[] = [];
		chooseHandler = async (prompt, options) => {
			prompts.push(prompt);
			return options?.[0] ?? null;
		};

		await withMockBackend(
			(method, args) => {
				if (method === "linksTo") {
					return [
						{ path: writableRef, line: 1, column: 10, href: "specs/old.md", rest: "", from: "doc", kind: "markdown" },
						{ path: roRef, line: 1, column: 10, href: "../docs/specs/old.md", rest: "", from: "doc", kind: "markdown" },
					];
				}
				if (method === "read") {
					const p = String(args[0]);
					if (p === writableRef) return { text: "See [Old](specs/old.md).\n", binary: false, mtime: 1, encoding: "utf8" };
					if (p === roRef) return { text: "See [Old](../docs/specs/old.md).\n", binary: false, mtime: 1, encoding: "utf8" };
					if (p === toPath) return { text: "# New\n", binary: false, mtime: 1, encoding: "utf8" };
				}
				if (method === "write") {
					writes.push({ path: String(args[0]), text: String(args[1]) });
					return { mtime: 2 };
				}
				if (method === "docs") return [];
				if (method === "namesIn") return [];
				if (method === "files") return [toPath, writableRef, roRef];
				return null;
			},
			async () => {
				await viewDocs.followRename(fromPath, toPath, []);
			},
		);

		// Only the writable referrer was prompted & updated; RO referrer never touched and ZERO false "changed since" errors!
		expect(prompts.length).toBe(1);
		expect(prompts[0]).toContain("docs/guide.md");
		expect(writes.map((w) => w.path)).toEqual([writableRef]);
		expect(writes[0]!.text).toContain("specs/new.md");
		expect(state.messages.some((m) => m.kind === "error" && /changed since/i.test(m.text))).toBe(false);

		// Second check: workspaceKey switches (same Primary root!) during choose() -> ZERO writes!
		writes.length = 0;
		chooseHandler = async (_prompt, options) => {
			setState((s) => {
				s.workspace = {
					id: "ws-follow-2",
					root: ROOT,
					name: "proj-2",
					folders: [{ path: ROOT, name: "proj", primary: true }],
				};
			});
			flush();
			return options?.[0] ?? null;
		};
		await withMockBackend(
			(method, args) => {
				if (method === "linksTo") {
					return [{ path: writableRef, line: 1, column: 10, href: "specs/old.md", rest: "", from: "doc", kind: "markdown" }];
				}
				if (method === "read") {
					const p = String(args[0]);
					if (p === writableRef) return { text: "See [Old](specs/old.md).\n", binary: false, mtime: 1, encoding: "utf8" };
					if (p === toPath) return { text: "# New\n", binary: false, mtime: 1, encoding: "utf8" };
				}
				if (method === "write") {
					writes.push({ path: String(args[0]), text: String(args[1]) });
					return { mtime: 2 };
				}
				if (method === "docs") return [];
				if (method === "namesIn") return [];
				return null;
			},
			async () => {
				await viewDocs.followRename(fromPath, toPath, []);
			},
		);
		expect(writes).toEqual([]);
	});

	test("C2-D9 [CTR-07][STATE-09][ERR-02]: live mounted RowMenu closes immediately when a workspace folder toggles readOnly or primary", async () => {
		setState((s) => {
			s.workspace = {
				id: "ws-rm",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: "/ws/extra", name: "extra", readOnly: false },
				],
			};
		});
		flush();

		let disposeRm: (() => void) | undefined;
		createRoot((dispose) => {
			disposeRm = dispose;
			RowMenu();
		});
		try {
			flush();
			// 1. Toggle `readOnly: true` on workspace folder while menu is open -> must auto-close!
			const p1 = chooseFromMenu("Actions", ["Rename…", "Move to trash…"], { x: 40, y: 40 });
			flush();
			expect(rowMenuOpen()).toBe(true);
			setState((s) => {
				if (s.workspace?.folders) {
					s.workspace = {
						...s.workspace,
						folders: s.workspace.folders.map((f, i) => (i === 0 ? { ...f, readOnly: true } : f)),
					};
				}
			});
			flush();
			expect(rowMenuOpen()).toBe(false);
			expect(await p1).toBeNull();

			// 2. Toggle `primary` flag while menu is open -> must auto-close!
			const p2 = chooseFromMenu("Actions", ["Open"], { x: 40, y: 40 });
			flush();
			expect(rowMenuOpen()).toBe(true);
			setState((s) => {
				if (s.workspace?.folders) {
					s.workspace = {
						...s.workspace,
						root: "/ws/extra",
						folders: [
							{ path: ROOT, name: "proj", primary: false, readOnly: true },
							{ path: "/ws/extra", name: "extra", primary: true, readOnly: false },
						],
					};
				}
			});
			flush();
			expect(rowMenuOpen()).toBe(false);
			expect(await p2).toBeNull();
		} finally {
			disposeRm?.();
		}
	});

	test("C2-D10 [CTR-07][CTR-08][ERR-02][REQ-07][REQ-13][REQ-14]: createFileWithText fires historyChanged & cleans 0-byte orphans; ticket workflows guard isWorkspaceSettingsReadOnly, target.path RO, and workspaceKey", async () => {
		// 1. createFileWithText fires historyChanged on success AND trashes 0-byte orphan when write fails
		const fired: string[] = [];
		const stopHist = historyChanged.listen((p) => fired.push(p));
		const trashed: string[] = [];
		try {
			await withMockBackend(
				(method, args) => {
					if (method === "create") return null;
					if (method === "write") {
						if (String(args[0]).endsWith("fail.md")) throw new Error("disk full");
						return { mtime: 1 };
					}
					if (method === "sizes") return { [String((args[0] as string[])[0])]: 0 };
					if (method === "trash") {
						trashed.push(String(args[0]));
						return null;
					}
					return null;
				},
				async () => {
					const okDest = `${ROOT}/docs/ok.md`;
					await createFileWithText(okDest, "# Ok\n");
					expect(fired).toEqual([canonical(okDest)]);

					const failDest = `${ROOT}/docs/fail.md`;
					await expect(createFileWithText(failDest, "# Fail\n")).rejects.toThrow(/disk full/i);
					expect(trashed).toEqual([failDest]);
					expect(fired).toEqual([canonical(okDest)]);
				},
			);
		} finally {
			stopHist();
		}

		// 2. newDocIn uses createFileWithText (fires historyChanged)
		const firedDoc: string[] = [];
		const stopHist2 = historyChanged.listen((p) => firedDoc.push(p));
		askHandler = () => "overview";
		try {
			await withMockBackend(
				(method) => {
					if (method === "sizes") return {};
					if (method === "create") return null;
					if (method === "write") return { mtime: 1 };
					if (method === "read") return { text: "# overview\n", binary: false, mtime: 1, encoding: "utf8" };
					return null;
				},
				async () => {
					const ok = await newDocIn("docs");
					expect(ok).toBe(true);
					expect(firedDoc).toEqual([canonical(`${ROOT}/docs/overview.md`)]);
				},
			);
		} finally {
			stopHist2();
		}

		// 3. appendNoteToTicket checks `target.path` (catches nested RO ticket folder even when `docs/tickets` is writable!)
		const lockedTicketPath = `${ROOT}/docs/tickets/LIMS-77/LIMS-77.md`;
		let writeCount = 0;
		setState((s) => {
			s.workspace = {
				id: "ws-note",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/tickets/LIMS-77`, name: "LIMS-77", readOnly: true },
				],
			};
		});
		flush();
		await withMockBackend(
			(method) => {
				if (method === "docs") {
					return [{ path: lockedTicketPath, name: "LIMS-77/LIMS-77.md", group: "tickets", exists: true, ticket: "LIMS-77", status: "open" }];
				}
				if (method === "write") {
					writeCount++;
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				try {
					flush();
					await new Promise((r) => setTimeout(r, 220));
					await viewDocs.appendNoteToTicket("LIMS-77", "Agent note", "Agent summary");
				} finally {
					stop?.();
				}
			},
		);
		expect(writeCount).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 4. archiveTicket skips `saveSetting({ activeTicket: null }, "workspace")` when workspace settings (.ssl-studio) are RO
		resetViewState();
		const ticketPath = `${ROOT}/docs/tickets/LIMS-88.md`;
		setState((s) => {
			s.workspace = {
				id: "ws-ro-settings",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/.ssl-studio`, name: ".ssl-studio", readOnly: true },
				],
			};
			s.settings.activeTicket = "LIMS-88";
		});
		flush();
		expect(isWorkspaceSettingsReadOnly()).toBe(true);
		let saveSettingsCalls = 0;
		chooseHandler = (_prompt, opts) => opts?.find((o) => o.includes("keep status")) ?? opts?.[0] ?? null;
		await withMockBackend(
			(method) => {
				if (method === "list") return [];
				if (method === "docs") return [{ path: ticketPath, name: "LIMS-88.md", group: "tickets", exists: true, ticket: "LIMS-88", status: "done" }];
				if (method === "rename") return null;
				if (method === "linksTo") return [];
				if (method === "namesIn") return [];
				if (method === "saveSettings") {
					saveSettingsCalls++;
					return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, problems: [] };
				}
				return null;
			},
			async () => {
				await viewDocs.archiveTicket({ path: ticketPath, name: "LIMS-88.md", group: "tickets", exists: true, ticket: "LIMS-88", status: "done" });
			},
		);
		expect(saveSettingsCalls).toBe(0);

		// 5. archiveTicket aborts cleanly when workspaceKey changes mid-prompt (same Primary root!)
		resetViewState();
		let renameCalls = 0;
		setState((s) => {
			s.workspace = {
				id: "ws-arch-1",
				root: ROOT,
				name: "proj",
				folders: [{ path: ROOT, name: "proj", primary: true }],
			};
		});
		flush();
		chooseHandler = async (_prompt, opts) => {
			setState((s) => {
				s.workspace = {
					id: "ws-arch-2",
					root: ROOT,
					name: "proj-switched",
					folders: [{ path: ROOT, name: "proj", primary: true }],
				};
			});
			flush();
			return opts?.[0] ?? null;
		};
		await withMockBackend(
			(method) => {
				if (method === "list") return [];
				if (method === "rename") {
					renameCalls++;
					return null;
				}
				return null;
			},
			async () => {
				await viewDocs.archiveTicket({ path: ticketPath, name: "LIMS-88.md", group: "tickets", exists: true, ticket: "LIMS-88", status: "done" });
			},
		);
		expect(renameCalls).toBe(0);
	});

	test("C2-P2-2 [ERR-02][CTR-06][REQ-07][REQ-19][REQ-20][REQ-21]: MenuBar itemsOf honors bundle-ticket export targets, active ticket closeout/protocol RO, and Primary RO on secondary-folder docs", async () => {
		const flattenMenu = (entries: ReturnType<typeof itemsOf>) => {
			const map = new Map<string, { label: string; why?: string }>();
			const walk = (list: ReturnType<typeof itemsOf>) => {
				for (const item of list) {
					if (item === "separator") continue;
					if (item.kind === "submenu") walk(item.children);
					else map.set(item.label, { label: item.label, why: item.why });
				}
			};
			walk(entries);
			return map;
		};
		const fileMenu = MENU_BAR.find((m) => m.name === "File")!;
		const editMenu = MENU_BAR.find((m) => m.name === "Edit")!;
		const ticketFolder = `${ROOT}/docs/tickets/LIMS-1`;
		const ticketPath = `${ticketFolder}/LIMS-1.md`;
		const bundleTicket: DocFile = {
			path: ticketPath,
			name: "LIMS-1/LIMS-1.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-1",
			title: "Bundle Export Parity",
			status: "in progress",
			ticketFolder,
		};

		await withMockBackend(
			(method) => {
				if (method === "docs") return [bundleTicket];
				return null;
			},
			async () => {
				let stop: (() => void) | undefined;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				try {
					flush();
					await new Promise((r) => setTimeout(r, 220));

					// Case A: docs/exports is RO, but active bundle ticket LIMS-1's ticketFolder is writable -> every export stays: it is saved where the person says (ADR 0092)
					setState((s) => {
						s.workspace = {
							id: "ws-p22-a",
							root: ROOT,
							name: "proj",
							folders: [
								{ path: ROOT, name: "proj", primary: true, readOnly: false },
								{ path: `${ROOT}/docs/exports`, name: "exports", readOnly: true },
							],
						};
						s.settings.activeTicket = "LIMS-1";
					});
					flush();
					await new Promise((r) => setTimeout(r, 220));
					const caseA = flattenMenu(itemsOf(fileMenu.entries, null));
					expect(caseA.get("Export ticket release packet…")?.why).toBe("");
					expect(caseA.get("Export deployment manifest…")?.why).toBe("");
					expect(caseA.get("Export Release Bundle…")?.why).toBe("");
					expect(caseA.get("Export Traceability Matrix (RTM)…")?.why).toBe("");

					// Case B: docs/tickets/LIMS-1 is RO while docs/exports is writable -> what writes into it (closeout, test protocol) is disabled, an export of it is not
					setState((s) => {
						s.workspace = {
							id: "ws-p22-b",
							root: ROOT,
							name: "proj",
							folders: [
								{ path: ROOT, name: "proj", primary: true, readOnly: false },
								{ path: ticketFolder, name: "LIMS-1", readOnly: true },
							],
						};
						s.settings.activeTicket = "LIMS-1";
					});
					flush();
					await new Promise((r) => setTimeout(r, 220));
					const caseB = flattenMenu([...itemsOf(fileMenu.entries, null), ...itemsOf(editMenu.entries, null)]);
					expect(caseB.get("Export ticket release packet…")?.why).toBe("");
					expect(caseB.get("Export deployment manifest…")?.why).toBe("");
					expect(caseB.get("Close out active ticket…")?.why).toMatch(/read-only/i);
					expect(caseB.get("Generate test execution protocol…")?.why).toMatch(/read-only/i);
					expect(caseB.get("Export Release Bundle…")?.why).toBe("");
				} finally {
					stop?.();
				}
			},
		);

		// Case C: Primary folder is RO while active open Markdown doc lives in writable secondary folder -> approval & link-to-ticket disabled, set-doc-status enabled!
		const secDocPath = "/ws/secondary/note.md";
		const secUri = makeUri("file", secDocPath);
		const secModel = createFakeModel("---\ntitle: Secondary Note\nstatus: draft\n---\n\n# Note\n", "markdown", secUri);
		const secKey = canonical(secDocPath);
		documents.set(secKey, { path: secKey, binary: false, model: secModel as any, savedText: secModel.getValue(), mtime: 1, encoding: "utf8", eol: "\n" } as any);
		setState((s) => {
			s.workspace = {
				id: "ws-p22-c",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: true },
					{ path: "/ws/secondary", name: "secondary", readOnly: false },
				],
			};
			s.groups = [{ tabs: [secKey], active: secKey }];
			s.activeGroup = 0;
			s.centerView = "editors";
		});
		flush();
		const caseC = flattenMenu(itemsOf(fileMenu.entries, null));
		expect(caseC.get("Record document approval…")?.why).toMatch(/read-only/i);
		expect(caseC.get("Link document to ticket…")?.why).toMatch(/read-only/i);
		expect(caseC.get("Set document status…")?.why).toBe("");
	});

	test("C2-P2-3 [REQ-22][ERR-02][CTR-06][CTR-07]: importDocxDrop defers attachments RO check to backend for image-free drops and aborts on same-Primary workspaceKey switch", async () => {
		setState((s) => {
			s.workspace = {
				id: "ws-drop-1",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/attachments`, name: "attachments", readOnly: true },
				],
			};
		});
		flush();

		let rpcCalls = 0;
		const destDir = `${ROOT}/docs/knowledge/reference`;
		const attachDir = `${ROOT}/docs/attachments`;

		// 1. Image-free drop with explicit RO attachmentsDir delegates to backend and succeeds without upfront view rejection!
		let res: { path: string; images: string[]; warnings?: string[] } | null = null;
		await withMockBackend(
			(method) => {
				if (method === "importDocxBytes") {
					rpcCalls++;
					return { path: `${destDir}/clean.md`, images: [], conflict: false };
				}
				return null;
			},
			async () => {
				res = await viewDocs.importDocxDrop({
					fileName: "clean.docx",
					base64: "UEsDBA==",
					destDir,
					attachmentsDir: attachDir,
				});
			},
		);
		expect(rpcCalls).toBe(1);
		expect(res).not.toBeNull();
		expect(res!.path).toBe(`${destDir}/clean.md`);

		// 2. Switching workspaceKey (same Primary root!) during conflict prompt aborts before second importDocxBytes call!
		rpcCalls = 0;
		chooseHandler = async (_prompt, opts) => {
			setState((s) => {
				s.workspace = {
					id: "ws-drop-2",
					root: ROOT,
					name: "proj-switched",
					folders: [
						{ path: ROOT, name: "proj", primary: true, readOnly: false },
						{ path: "/ws/extra", name: "extra", readOnly: false },
					],
				};
			});
			flush();
			return opts?.[0] ?? null;
		};
		let res2: { path: string; images: string[]; warnings?: string[] } | null = null;
		await withMockBackend(
			(method) => {
				if (method === "importDocxBytes") {
					rpcCalls++;
					return { path: `${destDir}/dup.md`, existingPath: `${destDir}/dup.md`, images: [], conflict: true };
				}
				return null;
			},
			async () => {
				res2 = await viewDocs.importDocxDrop({
					fileName: "dup.docx",
					base64: "UEsDBA==",
					destDir,
				});
			},
		);
		expect(rpcCalls).toBe(1);
		expect(res2).toBeNull();
	});

	test("C2-P2-4 [ERR-02][CTR-06][REQ-06][REQ-16][REQ-17][REQ-20]: Docs archive counts & buildDocRowMenuItems enforce Layout 2 ticketFolder RO and destination archive/tickets RO", () => {
		const flattenEntries = (entries: ReturnType<typeof docsPanel.buildDocRowMenuItems>): string[] => {
			if (!entries) return [];
			const labels: string[] = [];
			const walk = (list: typeof entries) => {
				for (const item of list) {
					if (item === "separator") continue;
					if (typeof item === "string") labels.push(item);
					else if ("children" in item) {
						labels.push(item.label);
						walk(item.children);
					} else {
						labels.push(item.label);
					}
				}
			};
			walk(entries);
			return labels;
		};

		const l2TicketFolder = `${ROOT}/docs/tickets/LIMS-44`;
		const l2Ticket: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-44.md`,
			name: "LIMS-44.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-44",
			title: "Layout 2 Companion",
			status: "done",
			ticketFolder: l2TicketFolder,
		};

		// 1. Layout 2 ticket with writable .md + nested-RO sibling ticketFolder
		setState((s) => {
			s.workspace = {
				id: "ws-p24-1",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: l2TicketFolder, name: "LIMS-44", readOnly: true },
				],
			};
		});
		flush();
		expect(docsPanel.hasArchivableDoneTickets([l2Ticket])).toBe(false);
		expect(docsPanel.countArchivableDocs([l2Ticket])).toBe(0);
		const l2Labels = flattenEntries(docsPanel.buildDocRowMenuItems(l2Ticket));
		expect(l2Labels).not.toContain("Archive ticket…");
		expect(l2Labels).not.toContain("Rename…");
		expect(l2Labels).not.toContain("New file in ticket folder…");
		expect(l2Labels).not.toContain("Generate Test Execution Protocol (IQ/OQ/PQ)…");
		expect(l2Labels).toContain("Browse ticket files in Explorer");

		// 2. Nested-RO docs/tickets/archive hides Archive ticket… while keeping Set status & Rename…
		const flatTicket: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-45.md`,
			name: "LIMS-45.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-45",
			status: "done",
		};
		setState((s) => {
			s.workspace = {
				id: "ws-p24-2",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/tickets/archive`, name: "archive", readOnly: true },
				],
			};
		});
		flush();
		const archTicketRoLabels = flattenEntries(docsPanel.buildDocRowMenuItems(flatTicket));
		expect(archTicketRoLabels).not.toContain("Archive ticket…");
		expect(archTicketRoLabels).toContain("Set status");
		expect(archTicketRoLabels).toContain("Rename…");

		// 3. Nested-RO docs/specs/archive hides Archive / Retire… while keeping Rename…
		const specDoc: DocFile = {
			path: `${ROOT}/docs/specs/rule.md`,
			name: "rule.md",
			group: "specs",
			exists: true,
			status: "approved",
		};
		setState((s) => {
			s.workspace = {
				id: "ws-p24-3",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/specs/archive`, name: "archive", readOnly: true },
				],
			};
		});
		flush();
		const archSpecRoLabels = flattenEntries(docsPanel.buildDocRowMenuItems(specDoc));
		expect(archSpecRoLabels).not.toContain("Archive / Retire…");
		expect(archSpecRoLabels).toContain("Rename…");

		// 4. Nested-RO docs/tickets with writable docs/tickets/archive hides Unarchive ticket… on an archived ticket
		const archivedTicket: DocFile = {
			path: `${ROOT}/docs/tickets/archive/LIMS-12.md`,
			name: "archive/LIMS-12.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-12",
			status: "done",
		};
		setState((s) => {
			s.workspace = {
				id: "ws-p24-4",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/tickets`, name: "tickets", readOnly: true },
					{ path: `${ROOT}/docs/tickets/archive`, name: "archive", readOnly: false },
				],
			};
		});
		flush();
		const unarchRoLabels = flattenEntries(docsPanel.buildDocRowMenuItems(archivedTicket));
		expect(unarchRoLabels).not.toContain("Unarchive ticket…");
		expect(unarchRoLabels).not.toContain("Clone ticket…");

		// 5. Nested-RO docs/exports takes no export away: each is saved where the person says (ADR 0092)
		setState((s) => {
			s.workspace = {
				id: "ws-p24-5",
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/exports`, name: "exports", readOnly: true },
				],
			};
		});
		flush();
		const expLabels = flattenEntries(docsPanel.buildDocRowMenuItems(l2Ticket));
		expect(expLabels).toContain("Release packet (HTML)…");
		expect(expLabels).toContain("Release packet (Word .docx)…");
		expect(expLabels).toContain("Deployment manifest (Markdown)…");
		expect(expLabels).toContain("Export standalone HTML…");
		expect(expLabels).toContain("Export as Word (.docx)…");
		expect(expLabels).toContain("Traceability Matrix (RTM)…");
	});

	test("C2-P2-5 [CTR-07][REQ-16][STATE-02]: Docs bulk handlers & editDocFrontMatter abort cleanly on same-Primary workspaceKey switch", async () => {
		const docPath = `${ROOT}/docs/tickets/LIMS-50.md`;
		setState((s) => {
			s.workspace = {
				id: "ws-p25-ab",
				root: ROOT,
				name: "proj + b",
				folders: [
					{ path: ROOT, name: "proj", primary: true },
					{ path: "/ws/b", name: "b" },
				],
			};
		});
		flush();

		let writes = 0;
		let changed = true;
		await withMockBackend(
			(method) => {
				if (method === "read") {
					// Same Primary root, different secondary folder -> workspaceKey changes mid-read!
					setState((s) => {
						s.workspace = {
							id: "ws-p25-ac",
							root: ROOT,
							name: "proj + c",
							folders: [
								{ path: ROOT, name: "proj", primary: true },
								{ path: "/ws/c", name: "c" },
							],
						};
					});
					flush();
					return { binary: false, text: "---\nticket: LIMS-50\nstatus: open\n---\n\n# LIMS-50\n" };
				}
				if (method === "write") {
					writes++;
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				changed = await docsPanel.editDocFrontMatter(docPath, "status", (t) => t.replace("status: open", "status: done"));
			},
		);
		expect(changed).toBe(false);
		expect(writes).toBe(0);

		// Structural check: every bulk handler + Tag onMenu in Docs.tsx captures startWsKey and guards via sameWorkspace(startRoot, startWsKey)
		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		for (const [startNeedle, endNeedle] of [
			["const bulkSetStatus = async () => {", "const bulkAddTag = async () => {"],
			["const bulkAddTag = async () => {", "const bulkSetRelease = async () => {"],
			["const bulkSetRelease = async () => {", "const bulkGovernance = async () => {"],
			["const bulkGovernance = async () => {", "const bulkBundleOrRtm = async () => {"],
			["const bulkBundleOrRtm = async () => {", "const bulkArchive = async () => {"],
		] as const) {
			const s = docsSrc.indexOf(startNeedle);
			const e = docsSrc.indexOf(endNeedle, s);
			expect(s, `${startNeedle} exists`).toBeGreaterThan(-1);
			expect(e, `${endNeedle} exists`).toBeGreaterThan(s);
			const fn = docsSrc.slice(s, e);
			expect(fn, `${startNeedle} captures startWsKey`).toContain("const startWsKey = workspaceKey(state.workspace);");
			expect(fn, `${startNeedle} captures startEpoch`).toContain("const startEpoch = workspaceResetEpoch();");
			expect(fn, `${startNeedle} checks sameWorkspace(startRoot, startWsKey, startEpoch)`).toContain("sameWorkspace(startRoot, startWsKey, startEpoch)");
		}
	});
});

// =============================================================================
// 7. Cycle 3 Adversarial QA View Ratchets (C3-D1, C3-D5, C3-D7, C3-D9, C3-D11, C3-D12)
// =============================================================================

describe("7. Cycle 3 Adversarial QA View Ratchets [REQ-02][REQ-07][REQ-09][REQ-16][REQ-19][REQ-20][REQ-21][REQ-22][CTR-06][CTR-07][CTR-12][STATE-02][STATE-09][ERR-02][ERR-12]", () => {
	test("C3-D1 [REQ-20][REQ-21][CTR-12][ERR-12]: export HTML uses hardened sanitizeRendered/sanitizeMermaidSvg, unspoofable Mermaid tokens, no duplicate highlight pass, and sandboxed print iframe", async () => {
		const {
			renderedKeepsElement,
			renderedKeepsStyle,
			renderedKeepsSvgDataSrc,
			RENDERED_PURIFY_CONFIG,
		} = await import("../src/view/editor/cmLiveShared");
		const { sanitizeMermaidSvg } = await import("../src/view/editor/cmMermaid");

		// Hardened policy blocks `<style>`, `<form>`, `<svg>`, `<math>`, `background`, `srcset`, `srcdoc`, `action`, non-checkbox `<input>`, CSS `url()`, and scripted SVG data URIs.
		for (const tag of ["style", "form", "button", "svg", "math", "iframe", "feimage"]) {
			expect(RENDERED_PURIFY_CONFIG.FORBID_TAGS).toContain(tag);
		}
		for (const attr of ["background", "srcset", "action", "formaction", "srcdoc"]) {
			expect(RENDERED_PURIFY_CONFIG.FORBID_ATTR).toContain(attr);
		}
		expect(renderedKeepsElement("input", "text")).toBe(false);
		expect(renderedKeepsElement("input", "submit")).toBe(false);
		expect(renderedKeepsElement("input", "checkbox")).toBe(true);

		const styleData = { attrName: "style", attrValue: "background-image:url(https://evil.test/x.png);color:red", keepAttr: true };
		renderedKeepsStyle(styleData);
		expect(styleData.attrValue).not.toMatch(/url\s*\(/i);

		const badSvgData = {
			attrName: "src",
			attrValue: `data:image/svg+xml;base64,${Buffer.from("<svg><script>alert(1)</script></svg>", "utf8").toString("base64")}`,
			keepAttr: true,
		};
		renderedKeepsSvgDataSrc(badSvgData);
		expect(badSvgData.keepAttr).toBe(false);

		const cleanMermaid = sanitizeMermaidSvg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>');
		expect(cleanMermaid).not.toContain("<script");
		expect(cleanMermaid).toContain("<rect");

		// Structural check on `renderCleanHtmlForExport` & `printHtmlDocument`:
		const pdSrc = readSrc("src/view/projectDocs.ts");
		const renderFn = pdSrc.slice(
			pdSrc.indexOf("export async function renderCleanHtmlForExport("),
			pdSrc.indexOf("function downloadBlobFile("),
		);
		expect(renderFn).toContain("sanitizeRendered(rawHtml)");
		expect(renderFn).toContain("sanitizeMermaidSvg(svg)");
		expect(renderFn).not.toContain("DOMPurify.sanitize");
		expect(renderFn).not.toContain("data-export-mermaid");
		expect(renderFn).not.toContain("==([^=\\n]+)==");

		const printFn = pdSrc.slice(
			pdSrc.indexOf("function printHtmlDocument("),
			pdSrc.indexOf("export async function exportDocAs("),
		);
		expect(printFn).toContain('frame.setAttribute("sandbox", "allow-same-origin allow-modals")');
		expect(printFn).not.toContain("allow-scripts");

		// End-to-end quote-aware export style pass (C3-P2-1): clean title attr with embedded `style='...' onmouseover=...` must NEVER break out!
		const postSanitizeTable = inlineExportStyles(
			`<table title="x style='a' onmouseover=alert(1) z=" data-style="keep"><tr><td title="a > b" style="text-align:right">val</td></tr></table>`,
		);
		expect(postSanitizeTable).toContain(`title="x style='a' onmouseover=alert(1) z="`);
		expect(postSanitizeTable).toContain(`data-style="keep"`);
		expect(postSanitizeTable).toMatch(/^<table style="border-collapse:collapse;[^"]+" title="x style='a' onmouseover=alert\(1\) z=" data-style="keep">/);
		const tdMatch = /<td\b[^>]*>val<\/td>/.exec(postSanitizeTable);
		expect(tdMatch).toBeNull(); // quoted `a > b` means naive `[^>]*` won't capture full tag, confirming real scanner handled `>` inside quotes!
		expect(postSanitizeTable).toContain(`<td title="a > b" style="border:1px solid #d4d4d8;padding:6px 10px;text-align:left;vertical-align:top;text-align:right">val</td>`);
	});

	test("C3-D5 [REQ-02][REQ-07][REQ-16][REQ-20][REQ-21][REQ-22][CTR-07][STATE-02]: same-Primary workspace reset (workspaceResetEpoch) cancels in-flight useProject, editDocFrontMatter, setStatus, tickTask, unlinkSchemaDocSql, closeoutTicket, exportDocAs, importDocxDrop, newFolderIn & splitTicketSubticket", async () => {
		const pendingResets: Promise<void>[] = [];
		const triggerSamePrimaryReset = () => {
			const ws = snapshot(state).workspace!;
			const p = handleRemoteWorkspaceChange(
				{
					root: ws.root,
					name: ws.name,
					folders: (ws.folders ?? []).map((f) => ({ ...f })),
					...(ws.workspaceFile ? { workspaceFile: ws.workspaceFile } : {}),
				},
				"reset",
			).catch(() => {});
			pendingResets.push(p);
			flush();
		};
		const drainResets = async () => {
			await Promise.all(pendingResets.splice(0));
		};

		// 1. useProject discards stale docs() response resolved AFTER a same-Primary `"reset"`!
		const epochBefore = workspaceResetEpoch();
		let releaseFirstDocs!: () => void;
		let docsCall = 0;
		await withMockBackend(
			(method) => {
				if (method === "docs") {
					docsCall++;
					if (docsCall === 1) {
						return new Promise<DocFile[]>((res) => {
							releaseFirstDocs = () =>
								res([{ path: `${ROOT}/docs/stale.md`, name: "stale.md", group: "docs", exists: true }]);
						});
					}
					return [{ path: `${ROOT}/docs/fresh.md`, name: "fresh.md", group: "docs", exists: true }];
				}
				return null;
			},
			async () => {
				let stop!: () => void;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				try {
					for (let i = 0; i < 100 && !docsCall; i++) await new Promise((r) => setTimeout(r, 20));
					expect(docsCall).toBe(1);
					// Same Primary root & same workspaceKey — ONLY workspaceResetEpoch() increments!
					triggerSamePrimaryReset();
					expect(workspaceResetEpoch()).toBeGreaterThan(epochBefore);
					releaseFirstDocs();
					for (let i = 0; i < 100 && !docs().some((d) => d.name === "fresh.md"); i++) {
						expect(docs().some((d) => d.name === "stale.md")).toBe(false);
						await new Promise((r) => setTimeout(r, 20));
					}
					expect(docs().some((d) => d.name === "stale.md")).toBe(false);
					expect(docs().some((d) => d.name === "fresh.md")).toBe(true);
					await drainResets();
				} finally {
					stop();
				}
			},
		);

		// 2. editDocFrontMatter, setStatus, tickTask, unlinkSchemaDocSql, newFolderIn, and importDocxDrop abort cleanly with 0 writes on same-Primary `"reset"`.
		const docPath = `${ROOT}/docs/tickets/LIMS-77.md`;
		let writes = 0;
		let creates = 0;
		let statusRes = true;
		let editRes = true;
		let folderRes = true;
		askHandler = async () => {
			triggerSamePrimaryReset();
			return "sub-folder";
		};
		await withMockBackend(
			(method) => {
				if (method === "read") {
					triggerSamePrimaryReset();
					return { binary: false, text: "---\nticket: LIMS-77\nstatus: open\nsource: schema/a.sql\n---\n\n- [ ] Task one\n" };
				}
				if (method === "write") {
					writes++;
					return { mtime: 1 };
				}
				if (method === "create") {
					creates++;
					return null;
				}
				if (method === "importDocxBytes") {
					triggerSamePrimaryReset();
					return { path: `${ROOT}/docs/imported.md`, images: [] };
				}
				return null;
			},
			async () => {
				editRes = await docsPanel.editDocFrontMatter(docPath, "status", (t) => t.replace("open", "done"));
				statusRes = await viewDocs.setStatus(docPath, "done");
				await viewDocs.tickTask(docPath, 0);
				await viewDocs.unlinkSchemaDocSql(docPath);
				folderRes = await newFolderIn("docs", false);
				const dropRes = await viewDocs.importDocxDrop({
					fileName: "drop.docx",
					base64: "UEs=",
					destDir: `${ROOT}/docs`,
				});
				expect(dropRes).toBeNull();
				await drainResets();
			},
		);
		expect(editRes).toBe(false);
		expect(statusRes).toBe(false);
		expect(folderRes).toBe(false);
		expect(writes).toBe(0);
		expect(creates).toBe(0);

		// 3. Structural guarantee: ZERO 2-arg `sameWorkspace(a, b)` or legacy `root() !== startRoot` checks remain in projectDocs.ts / Docs.tsx,
		//    and commands.ts export-ticket-packet / export-deployment-manifest check workspaceResetEpoch().
		for (const rel of ["src/view/projectDocs.ts", "src/view/panels/Docs.tsx"]) {
			const src = readSrc(rel);
			const body = src.slice(src.indexOf("const sameWorkspace") + 260);
			expect(body, `${rel} must not contain 2-arg sameWorkspace calls`).not.toMatch(/sameWorkspace\([^,\n]+,[^,\n)]+\)/);
			expect(body, `${rel} must not contain root() !== startRoot checks`).not.toMatch(/root\(\)\s*!==\s*(?:startRoot|wsRoot)/);
		}
		const cmdSrc = readSrc("src/view/commands.ts");
		for (const [idNeedle, nextNeedle] of [
			['id: "export-ticket-packet"', 'id: "export-deployment-manifest"'],
			['id: "export-deployment-manifest"', 'id: "closeout-ticket"'],
		] as const) {
			const block = cmdSrc.slice(cmdSrc.indexOf(idNeedle), cmdSrc.indexOf(nextNeedle));
			expect(block, `${idNeedle} checks workspaceResetEpoch`).toContain("workspaceResetEpoch() !== startEpoch");
		}
	});

	test("C3-D9 [REQ-07][REQ-09][REQ-19][REQ-22][CTR-06][ERR-02]: nested Read-Only pre-flight checks block link/unlink, importTickets, importLegacyDoc, onboardBrownfieldWorkspace & generateTestExecutionProtocol", async () => {
		const nestedRoSetup = (roRel: string) => {
			resetViewState({ readOnly: false });
			const roPath = `${ROOT}/${roRel}`;
			setState((s) => {
				s.workspace = {
					root: ROOT,
					name: "proj",
					folders: [
						{ path: ROOT, name: "proj", primary: true, readOnly: false },
						{ path: roPath, name: roRel, readOnly: true },
					],
				};
			});
			flush();
			return roPath;
		};

		// 1. importLegacyDoc offers no folder that is read-only, and refuses one that is chosen all the same, without calling importDocFile.
		const readOnlySpecs = nestedRoSetup("docs/specs");
		let importDocFileCalls = 0;
		let offered: string[] = [];
		quickPickHandler = async ({ items }: any) => ((offered = items.map((each: any) => each.label)), readOnlySpecs);
		await withMockBackend(
			(method) => {
				if (method === "importDocFile") {
					importDocFileCalls++;
					return { path: `${ROOT}/docs/specs/x.md`, images: [], kind: "md" };
				}
				if (method === "files") return [`${ROOT}/docs/specs/wells.md`, `${ROOT}/docs/rain.md`];
				return null;
			},
			async () => {
				await viewDocs.importLegacyDoc(undefined, `${ROOT}/external.md`);
			},
		);
		expect(offered).toEqual(["Beside external.md", "docs", "Another folder…"]);
		expect(importDocFileCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 2. generateTestExecutionProtocol refuses nested RO `docs/tests` BEFORE phase/environment QuickPicks!
		nestedRoSetup("docs/tests");
		const ticketPath = `${ROOT}/docs/tickets/LIMS-88.md`;
		const ticketDoc: DocFile = {
			path: ticketPath,
			name: "LIMS-88.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-88",
			title: "RO Protocol Test",
			status: "open",
		};
		let phasePickCalls = 0;
		quickPickHandler = async () => {
			phasePickCalls++;
			return "OQ";
		};
		await withMockBackend(
			(method) => {
				if (method === "docs") return [ticketDoc];
				return null;
			},
			async () => {
				let stop!: () => void;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 200));
				try {
					await viewDocs.generateTestExecutionProtocol(ticketPath);
				} finally {
					stop();
				}
			},
		);
		expect(phasePickCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 3. onboardBrownfieldWorkspace refuses nested RO `docs/registries` before prompting QuickPick!
		nestedRoSetup("docs/registries");
		let onboardPickCalls = 0;
		quickPickHandler = async () => {
			onboardPickCalls++;
			return "onboard";
		};
		await withMockBackend(
			(method) => {
				if (method === "files") return [`${ROOT}/src/main.ssl`];
				if (method === "read") throw new Error("ENOENT");
				return null;
			},
			async () => {
				await viewDocs.onboardBrownfieldWorkspace();
			},
		);
		expect(onboardPickCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 4. linkDocumentToTicket & unlinkDocumentFromTicket refuse nested RO target doc without writing!
		const roKnowledge = nestedRoSetup("docs/knowledge");
		const roTarget: DocFile = {
			path: `${roKnowledge}/reference/locked.md`,
			name: "locked.md",
			group: "knowledge",
			kind: "reference",
			exists: true,
			title: "Locked Ref",
		};
		let linkWrites = 0;
		quickPickHandler = async () => roTarget;
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [ticketDoc, roTarget];
				if (method === "read") {
					const p = String(args[0] ?? "");
					if (p === ticketPath) return { binary: false, text: "---\nticket: LIMS-88\n---\n\n# LIMS-88\n" };
					return { binary: false, text: "---\nticket: LIMS-88\n---\n\n# Locked\n" };
				}
				if (method === "write") {
					linkWrites++;
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				let stop!: () => void;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				await new Promise((r) => setTimeout(r, 200));
				try {
					await viewDocs.linkDocumentToTicket(ticketPath, "LIMS-88");
					await viewDocs.unlinkDocumentFromTicket(ticketPath, "LIMS-88", roTarget);
				} finally {
					stop();
				}
			},
		);
		expect(linkWrites).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 5. importTickets skips nested RO ticket subfolder without writing!
		const roSub = nestedRoSetup("docs/tickets/LIMS-RO");
		const roTicketPath = `${roSub}/LIMS-RO.md`;
		const roTicketDoc: DocFile = {
			path: roTicketPath,
			name: "LIMS-RO.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-RO",
			ticketFolder: roSub,
			title: "Old",
			status: "open",
		};
		let ticketImportWrites = 0;
		askHandler = async () => `${ROOT}/export.csv`;
		chooseHandler = async () => "Update existing";
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [roTicketDoc];
				if (method === "read") {
					const p = String(args[0] ?? "");
					if (p.endsWith("export.csv")) return { binary: false, text: "Issue key,Summary,Status\nLIMS-RO,Updated,Done\n" };
					return { binary: false, text: "---\nticket: LIMS-RO\nstatus: open\ntitle: Old\n---\n\n# LIMS-RO: Old\n" };
				}
				if (method === "write") {
					ticketImportWrites++;
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				await viewDocs.importTickets();
			},
		);
		expect(ticketImportWrites).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);
	});

	test("C3-D11 [REQ-02][STATE-09]: Rows, RowMenu (window + panel), and FilterBox guard IME composition (isComposing / keyCode === 229) behaviorally and structurally", async () => {
		const { filterKey, filterToggle, handleFilterBoxKeyDown } = await import("../src/view/FilterBox");

		// 1. Behavioral IME dispatch verification on FilterBox keydown & Ctrl+F filterKey:
		let filterVal = "abc";
		let dismissed = 0;
		let customKeys = 0;
		let disposeFb: (() => void) | undefined;
		try {
			let toggle!: ReturnType<typeof filterToggle>;
			createRoot((dispose) => {
				disposeFb = dispose;
				toggle = filterToggle(
					() => filterVal,
					(v) => {
						filterVal = v;
					},
				);
			});
			// Composing Ctrl+F (isComposing: true or keyCode 229) must NOT open filter box!
			const mkKey = (overrides: Record<string, any>) =>
				({
					key: "f",
					ctrlKey: false,
					metaKey: false,
					shiftKey: false,
					altKey: false,
					isComposing: false,
					keyCode: 0,
					target: { closest: () => null },
					currentTarget: { value: filterVal },
					preventDefault() {},
					stopPropagation() {},
					...overrides,
				}) as any;
			expect(filterKey(mkKey({ key: "f", ctrlKey: true, isComposing: true }), toggle)).toBe(false);
			expect(filterKey(mkKey({ key: "f", ctrlKey: true, keyCode: 229 }), toggle)).toBe(false);
			expect(filterKey(mkKey({ key: "f", ctrlKey: true }), toggle)).toBe(true);
			expect(toggle.shown()).toBe(true);

			const handlers = {
				toggle,
				onInput: (v: string) => {
					filterVal = v;
				},
				onDismiss: () => {
					dismissed++;
				},
				onKeyDown: () => {
					customKeys++;
				},
			};
			// Composing Escape & ArrowDown are ignored (never clear filterVal or fire onKeyDown).
			handleFilterBoxKeyDown(mkKey({ key: "Escape", isComposing: true, keyCode: 27 }), handlers);
			handleFilterBoxKeyDown(mkKey({ key: "ArrowDown", isComposing: false, keyCode: 229 }), handlers);
			expect(filterVal).toBe("abc");
			expect(customKeys).toBe(0);
			expect(dismissed).toBe(0);

			// Non-composing Escape clears text first, then dismisses on second Escape; ArrowDown forwards!
			handleFilterBoxKeyDown(mkKey({ key: "ArrowDown", keyCode: 40 }), handlers);
			expect(customKeys).toBe(1);
			handleFilterBoxKeyDown(mkKey({ key: "Escape", keyCode: 27, currentTarget: { value: filterVal } }), handlers);
			expect(filterVal).toBe("");
			expect(dismissed).toBe(0);
			handleFilterBoxKeyDown(mkKey({ key: "Escape", keyCode: 27, currentTarget: { value: "" } }), handlers);
			expect(dismissed).toBe(1);
			expect(toggle.shown()).toBe(false);
		} finally {
			disposeFb?.();
		}

		// 2. Structural IME guards on Rows.tsx, RowMenu.tsx (window + panel), and FilterBox.tsx:
		const rowsSrc = readSrc("src/view/panels/Rows.tsx");
		const rowMenuSrc = readSrc("src/view/panels/RowMenu.tsx");
		const filterBoxSrc = readSrc("src/view/FilterBox.tsx");

		const rowsKey = rowsSrc.slice(rowsSrc.indexOf("const onKeyDown = (e: KeyboardEvent)"), rowsSrc.indexOf("const inRow ="));
		expect(rowsKey).toContain("if (e.isComposing || e.keyCode === 229) return;");

		const rmWinKey = rowMenuSrc.slice(rowMenuSrc.indexOf("const onWindowKey = (e: KeyboardEvent)"), rowMenuSrc.indexOf("const onLeave ="));
		expect(rmWinKey).toContain("if (e.isComposing || e.keyCode === 229) return;");

		const rmPanelKey = rowMenuSrc.slice(rowMenuSrc.indexOf("const onPanelKeyDown = ("), rowMenuSrc.indexOf("const renderItems = ("));
		expect(rmPanelKey).toContain("if (e.isComposing || e.keyCode === 229) return;");

		expect(filterBoxSrc).toContain("onKeyDown={(e) => handleFilterBoxKeyDown(e, props)}");
	});

	test("C3-P2-4 [REQ-07][REQ-12][REQ-14][REQ-19][CTR-07][ERR-02]: same-Primary reset cancels linkNonTicketToTicket, renameTagAcrossWorkspace, trashTicket, archiveTicket, commands & schemaHover; commands enforce nested-RO pre-flight before QuickPick", async () => {
		const pendingResets: Promise<void>[] = [];
		const triggerSamePrimaryReset = () => {
			const ws = snapshot(state).workspace!;
			pendingResets.push(
				handleRemoteWorkspaceChange(
					{
						root: ws.root,
						name: ws.name,
						folders: (ws.folders ?? []).map((f) => ({ ...f })),
						...(ws.workspaceFile ? { workspaceFile: ws.workspaceFile } : {}),
					},
					"reset",
				).catch(() => {}),
			);
			flush();
		};
		const drainResets = async () => {
			await Promise.all(pendingResets.splice(0));
		};

		// 1. linkNonTicketToTicket aborts mid-initial-read AND mid-re-read on same-Primary reset with 0 writes & 0 stale toasts.
		resetViewState({ readOnly: false });
		const specPath = `${ROOT}/docs/specs/s1.md`;
		const ticketDoc: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-91.md`,
			name: "LIMS-91.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-91",
			title: "Reset Link Ticket",
			status: "open",
		};
		let writes = 0;
		let pickCalls = 0;
		quickPickHandler = async () => {
			pickCalls++;
			return ticketDoc;
		};
		await withMockBackend(
			(method) => {
				if (method === "read") {
					triggerSamePrimaryReset();
					return { binary: false, text: "---\nstatus: draft\n---\n# Spec\n" };
				}
				if (method === "write") {
					writes++;
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				await viewDocs.linkNonTicketToTicket(specPath);
				await drainResets();
			},
		);
		expect(pickCalls).toBe(0);
		expect(writes).toBe(0);

		// 2. renameTagAcrossWorkspace aborts mid-read on same-Primary reset with 0 writes & 0 toasts.
		resetViewState({ readOnly: false });
		const taggedDoc: DocFile = {
			path: `${ROOT}/docs/knowledge/reference/note.md`,
			name: "note.md",
			group: "knowledge",
			kind: "reference",
			exists: true,
			tags: ["legacy"],
		};
		askHandler = async () => "modern";
		chooseHandler = async (_p, opts) => opts?.[0] ?? null;
		await withMockBackend(
			(method) => {
				if (method === "docs") return [taggedDoc];
				if (method === "read") {
					triggerSamePrimaryReset();
					return { binary: false, text: "---\ntags: [legacy]\n---\nBody #legacy\n" };
				}
				if (method === "write") {
					writes++;
					return { mtime: 1 };
				}
				return null;
			},
			async () => {
				let stop!: () => void;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				try {
					await new Promise((r) => setTimeout(r, 200));
					await viewDocs.renameTagAcrossWorkspace("legacy");
					await drainResets();
				} finally {
					stop();
				}
			},
		);
		expect(writes).toBe(0);

		// 3. Layout-2 trashTicket aborts after first backend.trash(file.path) if workspace resets mid-trash -> NEVER trashes sibling folder or emits stale toast!
		resetViewState({ readOnly: false });
		const l2Ticket: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-92.md`,
			name: "LIMS-92.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-92",
			title: "Layout 2 Ticket",
			ticketFolder: `${ROOT}/docs/tickets/LIMS-92`,
			ticketFileCount: 1,
		};
		const trashed: string[] = [];
		chooseHandler = async (_p, opts) => opts?.[0] ?? null;
		await withMockBackend(
			(method, args) => {
				if (method === "linksTo" || method === "namesIn") return [];
				if (method === "trash") {
					trashed.push(String(args[0]));
					triggerSamePrimaryReset();
					return true;
				}
				return null;
			},
			async () => {
				await viewDocs.trashTicket(l2Ticket);
				await drainResets();
			},
		);
		expect(trashed).toEqual([l2Ticket.path]);
		expect(state.messages.some((m) => /Moved .* to the trash/i.test(m.text))).toBe(false);

		// 4. commands.ts nested-RO pre-flight blocks `set-doc-status`, `archive-ticket`, `unarchive-ticket`, `promote-question` BEFORE QuickPick!
		const { runCommand } = await import("../src/view/commands");
		const nestedRoDoc = `${ROOT}/docs/specs/locked.md`;
		resetViewState({ readOnly: false });
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/specs`, name: "specs", readOnly: true },
					{ path: `${ROOT}/docs/tickets`, name: "tickets", readOnly: true },
					{ path: `${ROOT}/docs/knowledge/decisions`, name: "decisions", readOnly: true },
				],
			};
			s.groups = [{ tabs: [nestedRoDoc], active: nestedRoDoc }];
			s.activeGroup = 0;
		});
		flush();
		pickCalls = 0;
		quickPickHandler = async () => {
			pickCalls++;
			return null;
		};
		for (const cmdId of ["set-doc-status", "archive-ticket", "unarchive-ticket", "promote-question"] as const) {
			runCommand(cmdId);
			await new Promise((r) => setTimeout(r, 10));
		}
		expect(pickCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 5. Structural guard on commands.ts dynamic imports & schemaHover.ts addSelectionToRegistry:
		const cmdSrc = readSrc("src/view/commands.ts");
		for (const fnNeedle of ["open-schema-at-cursor", "add-selection-to-registry", "async function runProjectDocAction("]) {
			const idx = cmdSrc.indexOf(fnNeedle);
			expect(idx, fnNeedle).toBeGreaterThan(-1);
			expect(cmdSrc.slice(idx, idx + 450), `${fnNeedle} guards sameCmdWorkspace`).toContain("sameCmdWorkspace(");
		}
		const shSrc = readSrc("src/view/editor/schemaHover.ts");
		const addSelBlock = shSrc.slice(shSrc.indexOf("export async function addSelectionToRegistry("));
		expect(addSelBlock).toContain("workspaceResetEpoch() !== startEpoch");
		expect(addSelBlock).toContain("workspaceKey(state.workspace) !== startWsKey");
	});

	test("C3-P3-1 & C3-P3-2 [REQ-07][CTR-07][CTR-08][ERR-02]: two-step ticket renames/unarchive/archiveAllDoneTickets roll back & abort on mid-rename reset, and Layout-2 nested-RO ticketFolder blocks before prompts", async () => {
		const pendingResets: Promise<void>[] = [];
		const triggerSamePrimaryReset = () => {
			const ws = snapshot(state).workspace!;
			pendingResets.push(
				handleRemoteWorkspaceChange(
					{
						root: ws.root,
						name: ws.name,
						folders: (ws.folders ?? []).map((f) => ({ ...f })),
						...(ws.workspaceFile ? { workspaceFile: ws.workspaceFile } : {}),
					},
					"reset",
				).catch(() => {}),
			);
			flush();
		};
		const drainResets = async () => {
			await Promise.all(pendingResets.splice(0));
		};

		// 1. Layout-2 `unarchiveTicket` with same-Primary reset during first `backend.rename`:
		//    must roll back primary (`toPrimary -> fromPrimary`), NEVER execute second `rename(fromSibling, toSibling)`, and emit 0 toasts.
		resetViewState({ readOnly: false });
		const archivedL2: DocFile = {
			path: `${ROOT}/docs/tickets/archive/LIMS-93.md`,
			name: "LIMS-93.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-93",
			title: "Archived L2",
			status: "done",
			ticketFolder: `${ROOT}/docs/tickets/archive/LIMS-93`,
		};
		let renames: [string, string][] = [];
		chooseHandler = async (_p, opts) => opts?.[0] ?? null;
		await withMockBackend(
			(method, args) => {
				if (method === "list" || method === "docs") return [];
				if (method === "rename") {
					const pair: [string, string] = [String(args[0]), String(args[1])];
					renames.push(pair);
					if (renames.length === 1) triggerSamePrimaryReset();
					return true;
				}
				return null;
			},
			async () => {
				await viewDocs.unarchiveTicket(archivedL2);
				await drainResets();
			},
		);
		expect(renames).toEqual([
			[`${ROOT}/docs/tickets/archive/LIMS-93.md`, `${ROOT}/docs/tickets/LIMS-93.md`],
			[`${ROOT}/docs/tickets/LIMS-93.md`, `${ROOT}/docs/tickets/archive/LIMS-93.md`],
		]);
		expect(state.messages.some((m) => /Restored|error/i.test(m.text) || m.kind === "error")).toBe(false);

		// 2. Layout-1 `renameTicket` with same-Primary reset during first `backend.rename(oldFolder, newFolder)`:
		//    must roll back `newFolder -> oldFolder`, NEVER rename inner doc `movedDoc -> renamedDoc`, and emit 0 toasts.
		resetViewState({ readOnly: false });
		const l1Ticket: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-94/LIMS-94.md`,
			name: "LIMS-94.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-94",
			title: "Bundle L1",
			ticketFolder: `${ROOT}/docs/tickets/LIMS-94`,
		};
		renames = [];
		askHandler = async () => "LIMS-940";
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [l1Ticket];
				if (method === "rename") {
					const pair: [string, string] = [String(args[0]), String(args[1])];
					renames.push(pair);
					if (renames.length === 1) triggerSamePrimaryReset();
					return true;
				}
				return null;
			},
			async () => {
				await viewDocs.renameTicket(l1Ticket);
				await drainResets();
			},
		);
		expect(renames).toEqual([
			[`${ROOT}/docs/tickets/LIMS-94`, `${ROOT}/docs/tickets/LIMS-940`],
			[`${ROOT}/docs/tickets/LIMS-940`, `${ROOT}/docs/tickets/LIMS-94`],
		]);
		expect(state.messages.some((m) => /Renamed/i.test(m.text) || m.kind === "error")).toBe(false);

		// 3. Layout-2 `renameTicket` with same-Primary reset + rejection during rename emits 0 stale error toasts.
		resetViewState({ readOnly: false });
		const l2Ticket: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-95.md`,
			name: "LIMS-95.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-95",
			title: "Sibling L2",
			ticketFolder: `${ROOT}/docs/tickets/LIMS-95`,
		};
		renames = [];
		askHandler = async () => "LIMS-950";
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [l2Ticket];
				if (method === "rename") {
					const pair: [string, string] = [String(args[0]), String(args[1])];
					renames.push(pair);
					if (renames.length === 1) {
						triggerSamePrimaryReset();
						throw new Error("EIO mid-reset");
					}
					return true;
				}
				return null;
			},
			async () => {
				await viewDocs.renameTicket(l2Ticket);
				await drainResets();
			},
		);
		expect(renames).toEqual([[`${ROOT}/docs/tickets/LIMS-95.md`, `${ROOT}/docs/tickets/LIMS-950.md`]]);
		expect(state.messages.some((m) => m.kind === "error" && /EIO mid-reset/.test(m.text))).toBe(false);

		// 4. Layout-2 `archiveAllDoneTickets` (`Docs.tsx`) rolls back primary & breaks on mid-rename same-Primary reset!
		resetViewState({ readOnly: false });
		const doneL2: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-96.md`,
			name: "LIMS-96.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-96",
			title: "Done L2",
			status: "done",
			ticketFolder: `${ROOT}/docs/tickets/LIMS-96`,
		};
		renames = [];
		chooseHandler = async (_p, opts) => opts?.[0] ?? null;
		await withMockBackend(
			(method, args) => {
				if (method === "docs") return [doneL2];
				if (method === "list") return [];
				if (method === "rename") {
					const pair: [string, string] = [String(args[0]), String(args[1])];
					renames.push(pair);
					if (renames.length === 1) triggerSamePrimaryReset();
					return true;
				}
				return null;
			},
			async () => {
				let stop!: () => void;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				try {
					await new Promise((r) => setTimeout(r, 200));
					await docsPanel.archiveAllDoneTickets();
					await drainResets();
				} finally {
					stop();
				}
			},
		);
		expect(renames).toEqual([
			[`${ROOT}/docs/tickets/LIMS-96.md`, `${ROOT}/docs/tickets/archive/LIMS-96.md`],
			[`${ROOT}/docs/tickets/archive/LIMS-96.md`, `${ROOT}/docs/tickets/LIMS-96.md`],
		]);
		expect(state.messages.some((m) => /Archived \d+ done/i.test(m.text))).toBe(false);

		// 5. C3-P3-2: Layout-2 ticket with writable `.md` and nested Read-Only `ticketFolder` blocks BEFORE modals
		//    in `renameTicket`, `archiveTicket`, `unarchiveTicket`, AND is excluded from `archive-ticket`/`unarchive-ticket` QuickPicks!
		resetViewState({ readOnly: false });
		const roActiveFolder = `${ROOT}/docs/tickets/LIMS-97`;
		const roArchivedFolder = `${ROOT}/docs/tickets/archive/LIMS-98`;
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: roActiveFolder, name: "LIMS-97", readOnly: true },
					{ path: roArchivedFolder, name: "LIMS-98", readOnly: true },
				],
			};
		});
		flush();
		const activeRoL2: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-97.md`,
			name: "LIMS-97.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-97",
			title: "Locked Folder Ticket",
			status: "open",
			ticketFolder: roActiveFolder,
		};
		const archivedRoL2: DocFile = {
			path: `${ROOT}/docs/tickets/archive/LIMS-98.md`,
			name: "LIMS-98.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-98",
			title: "Locked Archive Folder Ticket",
			status: "done",
			ticketFolder: roArchivedFolder,
		};
		let modalCalls = 0;
		askHandler = async () => {
			modalCalls++;
			return "LIMS-970";
		};
		chooseHandler = async () => {
			modalCalls++;
			return "Archive";
		};
		quickPickHandler = async () => {
			modalCalls++;
			return null;
		};
		await viewDocs.renameTicket(activeRoL2);
		await viewDocs.archiveTicket(activeRoL2);
		await viewDocs.unarchiveTicket(archivedRoL2);
		expect(modalCalls).toBe(0);

		const { runCommand } = await import("../src/view/commands");
		await withMockBackend(
			(method) => (method === "docs" ? [activeRoL2, archivedRoL2] : null),
			async () => {
				let stop!: () => void;
				createRoot((dispose) => {
					stop = dispose;
					useProject();
				});
				try {
					await new Promise((r) => setTimeout(r, 200));
					runCommand("archive-ticket");
					runCommand("unarchive-ticket");
					await new Promise((r) => setTimeout(r, 20));
				} finally {
					stop();
				}
			},
		);
		expect(modalCalls).toBe(0);
	});

	test("C3-P4-1, C3-P4-2 & C3-P4-3 [REQ-07][REQ-16][REQ-17][CTR-07][CTR-08][ERR-02]: bulkArchive helpers, createTicketFolder, archiveSpecOrDecision, followPlanPaths, put() & all catch blocks abort cleanly on same-Primary reset", async () => {
		const pendingResets: Promise<void>[] = [];
		const triggerSamePrimaryReset = () => {
			const ws = snapshot(state).workspace!;
			pendingResets.push(
				handleRemoteWorkspaceChange(
					{
						root: ws.root,
						name: ws.name,
						folders: (ws.folders ?? []).map((f) => ({ ...f })),
						...(ws.workspaceFile ? { workspaceFile: ws.workspaceFile } : {}),
					},
					"reset",
				).catch(() => {}),
			);
			flush();
		};
		const drainResets = async () => {
			await Promise.all(pendingResets.splice(0));
		};

		// 1. C3-P4-1a: `archiveTicketFilesAtomic` (used by `bulkArchive` & `archiveAllDoneTickets`) Layout-2 ticket where rename #1 triggers same-Primary reset -> rolls back primary, zero sibling rename, zero retargetScopedFolder, returns "aborted"!
		resetViewState({ readOnly: false });
		const l2Bulk: DocFile = {
			path: `${ROOT}/docs/tickets/LIMS-201.md`,
			name: "LIMS-201.md",
			group: "tickets",
			exists: true,
			ticket: "LIMS-201",
			title: "Bulk L2",
			status: "done",
			ticketFolder: `${ROOT}/docs/tickets/LIMS-201`,
		};
		let renames: [string, string][] = [];
		let retargets = 0;
		let linksToCalls = 0;
		const wsKey1 = workspaceKey(state.workspace);
		const epoch1 = workspaceResetEpoch();
		let ticketRes: Awaited<ReturnType<typeof docsPanel.archiveTicketFilesAtomic>> | undefined;
		await withMockBackend(
			(method, args) => {
				if (method === "list" || method === "docs") return [];
				if (method === "rename") {
					const pair: [string, string] = [String(args[0]), String(args[1])];
					renames.push(pair);
					if (renames.length === 1) triggerSamePrimaryReset();
					return true;
				}
				return null;
			},
			async () => {
				ticketRes = await docsPanel.archiveTicketFilesAtomic(
					l2Bulk,
					`${ROOT}/docs/tickets/archive`,
					ROOT,
					wsKey1,
					epoch1,
					() => {
						retargets++;
					},
				);
				await drainResets();
			},
		);
		expect(ticketRes as any).toEqual({ status: "aborted" });
		expect(renames).toEqual([
			[`${ROOT}/docs/tickets/LIMS-201.md`, `${ROOT}/docs/tickets/archive/LIMS-201.md`],
			[`${ROOT}/docs/tickets/archive/LIMS-201.md`, `${ROOT}/docs/tickets/LIMS-201.md`],
		]);
		expect(retargets).toBe(0);

		// 2. C3-P4-1b: `archiveSingleDocAtomic` (used by `bulkArchive` docsToArchive) where rename triggers same-Primary reset -> returns "aborted", zero toasts!
		resetViewState({ readOnly: false });
		const specBulk: DocFile = {
			path: `${ROOT}/docs/specs/spec-201.md`,
			name: "spec-201.md",
			group: "specs",
			exists: true,
			title: "Spec 201",
			status: "draft",
		};
		renames = [];
		const wsKey2 = workspaceKey(state.workspace);
		const epoch2 = workspaceResetEpoch();
		let docRes: Awaited<ReturnType<typeof docsPanel.archiveSingleDocAtomic>> | undefined;
		await withMockBackend(
			(method, args) => {
				if (method === "list" || method === "docs") return [];
				if (method === "rename") {
					renames.push([String(args[0]), String(args[1])]);
					triggerSamePrimaryReset();
					return true;
				}
				return null;
			},
			async () => {
				docRes = await docsPanel.archiveSingleDocAtomic(specBulk, ROOT, wsKey2, epoch2);
				await drainResets();
			},
		);
		expect(docRes as any).toEqual({ status: "aborted" });
		expect(renames).toEqual([[`${ROOT}/docs/specs/spec-201.md`, `${ROOT}/docs/specs/archive/spec-201.md`]]);
		expect(state.messages.some((m) => /Archived/i.test(m.text) || m.kind === "error")).toBe(false);

		// Also verify `bulkArchive` delegates to `archiveTicketFilesAtomic` + `archiveSingleDocAtomic` and guards every `followRename` catch with `sameWorkspace`.
		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		const bulkBlock = docsSrc.slice(
			docsSrc.indexOf("const bulkArchive = async () => {"),
			docsSrc.indexOf("const focusedTicketPaths ="),
		);
		expect(bulkBlock).toContain("archiveTicketFilesAtomic(");
		expect(bulkBlock).toContain("archiveSingleDocAtomic(");
		expect(bulkBlock.match(/catch \(e: any\) \{\s*if \(!sameWorkspace\(root, startWsKey, startEpoch\)\) break;/g)?.length).toBe(2);

		// 3. C3-P4-2a: `createTicketFolder` blocks nested-RO destination `folderPath` BEFORE opening choose()!
		resetViewState({ readOnly: false });
		const roDestFolder = `${ROOT}/docs/tickets/LIMS-202`;
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: roDestFolder, name: "LIMS-202", readOnly: true },
				],
			};
		});
		flush();
		let chooseCalls = 0;
		chooseHandler = async (_p, opts) => {
			chooseCalls++;
			return opts?.[0] ?? null;
		};
		expect(await viewDocs.createTicketFolder(`${ROOT}/docs/tickets/LIMS-202.md`)).toBeNull();
		expect(chooseCalls).toBe(0);

		// 4. C3-P4-2b: `createTicketFolder` mid-rename same-Primary reset (resolving & throwing) returns null, 0 linksTo, 0 toasts!
		for (const shouldThrow of [false, true]) {
			resetViewState({ readOnly: false });
			linksToCalls = 0;
			chooseHandler = async (_p, opts) => opts?.[0] ?? null;
			let res: string | null = "sentinel";
			await withMockBackend(
				(method) => {
					if (method === "docs") return [];
					if (method === "linksTo") {
						linksToCalls++;
						return [];
					}
					if (method === "rename") {
						triggerSamePrimaryReset();
						if (shouldThrow) throw new Error("EIO createTicketFolder");
						return true;
					}
					return null;
				},
				async () => {
					res = await viewDocs.createTicketFolder(`${ROOT}/docs/tickets/LIMS-203.md`);
					await drainResets();
				},
			);
			expect(res).toBeNull();
			expect(linksToCalls).toBe(0);
			expect(state.messages.some((m) => /Moved|EIO createTicketFolder/i.test(m.text) || m.kind === "error")).toBe(false);
		}

		// 5. C3-P4-2c: `archiveSpecOrDecision` mid-rename same-Primary reset (resolving & throwing) emits 0 toasts, 0 editDocFrontMatter reads, 0 followRename!
		for (const shouldThrow of [false, true]) {
			resetViewState({ readOnly: false });
			linksToCalls = 0;
			let reads = 0;
			chooseHandler = async (_p, opts) => opts?.[0] ?? null;
			await withMockBackend(
				(method) => {
					if (method === "list" || method === "docs") return [];
					if (method === "read") {
						reads++;
						return { binary: false, text: "---\nstatus: draft\n---\n# Spec\n" };
					}
					if (method === "linksTo") {
						linksToCalls++;
						return [];
					}
					if (method === "rename") {
						triggerSamePrimaryReset();
						if (shouldThrow) throw new Error("EIO archiveSpec");
						return true;
					}
					return null;
				},
				async () => {
					await docsPanel.archiveSpecOrDecision(specBulk);
					await drainResets();
				},
			);
			expect(reads).toBe(0);
			expect(linksToCalls).toBe(0);
			expect(state.messages.some((m) => /Archived|EIO archiveSpec/i.test(m.text) || m.kind === "error")).toBe(false);
		}

		// 6. C3-P4-3a: `followRename` -> `followPlanPaths` resets mid-read -> 0 stale "Update plan" modals & 0 toasts!
		resetViewState({ readOnly: false });
		const planPath = `${ROOT}/design/flow.plan.json`;
		const planDoc: DocFile = { path: planPath, name: "flow.plan.json", group: "plans", exists: true };
		const fromScript = `${ROOT}/src/old.ssl`;
		const toScript = `${ROOT}/src/new.ssl`;
		chooseCalls = 0;
		chooseHandler = async (_p, opts) => {
			chooseCalls++;
			return opts?.[0] ?? null;
		};
		await withMockBackend(
			(method) => {
				if (method === "linksTo" || method === "namesIn") return [];
				if (method === "docs") return [planDoc];
				if (method === "read") {
					triggerSamePrimaryReset();
					return {
						binary: false,
						text: JSON.stringify({
							version: 1,
							title: "Flow",
							targets: ["src/old.ssl"],
							nodes: [],
							edges: [],
						}),
					};
				}
				return null;
			},
			async () => {
				await viewDocs.followRename(fromScript, toScript, [planDoc]);
				await drainResets();
			},
		);
		expect(chooseCalls).toBe(0);
		expect(state.messages.some((m) => m.kind === "error")).toBe(false);

		// 7. C3-P4-3b: `followRename` -> `followPaths` `put()` rejects while workspace resets -> 0 stale error toasts!
		resetViewState({ readOnly: false });
		const refDoc = `${ROOT}/docs/guide.md`;
		let writeCalls = 0;
		chooseHandler = async (_p, opts) => opts?.[0] ?? null;
		await withMockBackend(
			(method) => {
				if (method === "linksTo") {
					return [{ path: refDoc, line: 1, column: 10, href: "../src/old.ssl", rest: "", from: "doc", kind: "markdown" }];
				}
				if (method === "docs" || method === "namesIn" || method === "files") return [];
				if (method === "read") return { binary: false, text: "See [Old](../src/old.ssl).\n" };
				if (method === "historyKeep") return true;
				if (method === "write") {
					writeCalls++;
					triggerSamePrimaryReset();
					throw new Error("EIO followWrite");
				}
				return null;
			},
			async () => {
				await viewDocs.followRename(fromScript, toScript, []);
				await drainResets();
			},
		);
		expect(writeCalls).toBe(1);
		expect(state.messages.some((m) => /EIO followWrite/i.test(m.text) || m.kind === "error")).toBe(false);
	});

	test("C3-P5-1, C3-P5-2 & C3-P5-3 [REQ-01][REQ-02][REQ-06][REQ-13][REQ-16][REQ-17][CTR-06][CTR-07][STATE-06][ERR-02]: await->modal guards, editDocFrontMatter/ER/newPlan/templater reset guards, and docs/STATE.md RO parity", async () => {
		const pendingResets: Promise<void>[] = [];
		const triggerSamePrimaryReset = () => {
			const ws = snapshot(state).workspace!;
			pendingResets.push(
				handleRemoteWorkspaceChange(
					{
						root: ws.root,
						name: ws.name,
						folders: (ws.folders ?? []).map((f) => ({ ...f })),
						...(ws.workspaceFile ? { workspaceFile: ws.workspaceFile } : {}),
					},
					"reset",
				).catch(() => {}),
			);
			flush();
		};
		const drainResets = async () => {
			await Promise.all(pendingResets.splice(0));
		};

		// 1. C3-P5-1a: `followRename` -> `followPaths` own-link scan resets during `backend.read` -> 0 stale modals!
		resetViewState({ readOnly: false });
		let chooseCalls = 0;
		chooseHandler = async (_p, opts) => {
			chooseCalls++;
			return opts?.[0] ?? null;
		};
		await withMockBackend(
			(method) => {
				if (method === "linksTo" || method === "namesIn" || method === "docs" || method === "files") return [];
				if (method === "read") {
					triggerSamePrimaryReset();
					return { binary: false, text: "See [Ref](./sibling.md).\n" };
				}
				return null;
			},
			async () => {
				await viewDocs.followRename(`${ROOT}/docs/old.md`, `${ROOT}/docs/sub/old.md`, []);
				await drainResets();
			},
		);
		expect(chooseCalls).toBe(0);

		// 2. C3-P5-1b: `followRename` -> `followNames` bare-name `wasThere()` resets during `backend.files` -> 0 stale modals!
		resetViewState({ readOnly: false });
		chooseCalls = 0;
		const refDoc = `${ROOT}/docs/guide.md`;
		const beforeList: DocFile[] = [
			{ path: `${ROOT}/docs/shot.png`, name: "shot.png", group: "docs", exists: true },
			{ path: refDoc, name: "guide.md", group: "docs", exists: true },
		];
		await withMockBackend(
			(method) => {
				if (method === "linksTo" || method === "docs") return [];
				if (method === "namesIn") {
					return [{ path: refDoc, line: 1, name: "shot.png", embed: true }];
				}
				if (method === "files") {
					triggerSamePrimaryReset();
					return [`${ROOT}/docs/assets/shot.png`, refDoc];
				}
				return null;
			},
			async () => {
				await viewDocs.followRename(`${ROOT}/docs/shot.png`, `${ROOT}/docs/assets/shot.png`, beforeList);
				await drainResets();
			},
		);
		expect(chooseCalls).toBe(0);

		// 3. C3-P5-1c: `generateSqlFromSchemaDoc` existing-SQL read resets during `backend.read` -> 0 danger overwrite modals!
		resetViewState({ readOnly: false });
		chooseCalls = 0;
		const schemaMd = `${ROOT}/schema/database/ORDERS.md`;
		const schemaSql = `${ROOT}/schema/database/ORDERS.sql`;
		const tableMd =
			"---\ntitle: ORDERS\nsource: schema/database/ORDERS.sql\n---\n\n# ORDERS\n\n| Column | Type | Null | Notes |\n| --- | --- | --- | --- |\n| ORDER_ID | NUMBER | NO | PK |\n";
		await withMockBackend(
			(method, args) => {
				if (method === "read") {
					const p = String(args[0] ?? "");
					if (p === schemaMd) return { binary: false, text: tableMd };
					if (p === schemaSql) {
						triggerSamePrimaryReset();
						return { binary: false, text: "CREATE TABLE ORDERS (OLD_COL VARCHAR2(10));\n" };
					}
				}
				return null;
			},
			async () => {
				await viewDocs.generateSqlFromSchemaDoc(schemaMd);
				await drainResets();
			},
		);
		expect(chooseCalls).toBe(0);

		// 4. C3-P5-1d: `linkSchemaDocToSql` initial doc read resets during `backend.read` -> 0 stale QuickPicks!
		resetViewState({ readOnly: false });
		let quickPickCalls = 0;
		quickPickHandler = async () => {
			quickPickCalls++;
			return null;
		};
		await withMockBackend(
			(method) => {
				if (method === "read") {
					triggerSamePrimaryReset();
					return { binary: false, text: tableMd };
				}
				return null;
			},
			async () => {
				await viewDocs.linkSchemaDocToSql(schemaMd);
				await drainResets();
			},
		);
		expect(quickPickCalls).toBe(0);

		// 5. C3-P5-2a: `editDocFrontMatter` closed-file reset during `backend.write` (resolve & reject) -> returns false, 0 throws, 0 historyChanged!
		for (const shouldThrow of [false, true]) {
			resetViewState({ readOnly: false });
			const fired: string[] = [];
			const unsub = historyChanged.listen((p) => fired.push(p));
			let res: boolean | undefined;
			let threw = false;
			try {
				await withMockBackend(
					(method) => {
						if (method === "read") return { binary: false, text: "---\nstatus: open\n---\n# T\n" };
						if (method === "historyKeep") return true;
						if (method === "write") {
							triggerSamePrimaryReset();
							if (shouldThrow) throw new Error("EIO editFM");
							return { mtime: 1 };
						}
						return null;
					},
					async () => {
						try {
							res = await docsPanel.editDocFrontMatter(`${ROOT}/docs/tickets/LIMS-250.md`, "status", (t) =>
								t.replace("open", "done"),
							);
						} catch {
							threw = true;
						}
						await drainResets();
					},
				);
			} finally {
				unsub();
			}
			expect(threw).toBe(false);
			expect(res as boolean | undefined).toBe(false);
			expect(fired).toEqual([]);
		}

		// 6. C3-P5-2b: `generate-er-diagram` and `new-plan` commands reset during `backend.write` (resolve & reject) -> 0 historyChanged & 0 stale toasts!
		const { runCommand } = await import("../src/view/commands");
		// The command brings it when it is needed: read here, it takes no part of the 40 ms below.
		await import("../src/view/plan/assist");
		for (const shouldThrow of [false, true]) {
			resetViewState({ readOnly: false });
			const fired: string[] = [];
			const unsub = historyChanged.listen((p) => fired.push(p));
			let erWriteCalls = 0;
			quickPickHandler = async () => "save";
			try {
				await withMockBackend(
					(method, args) => {
						if (method === "files") return [schemaSql];
						if (method === "sizes") return {};
						if (method === "read") {
							const p = String(args[0] ?? "");
							if (p === schemaSql) return { binary: false, text: "CREATE TABLE ORDERS (ORDER_ID NUMBER NOT NULL);\n" };
							throw new Error("ENOENT");
						}
						if (method === "write") {
							erWriteCalls++;
							triggerSamePrimaryReset();
							if (shouldThrow) throw new Error("EIO erWrite");
							return { mtime: 1 };
						}
						return null;
					},
					async () => {
						runCommand("generate-er-diagram");
						// Until it has written, however busy the machine is, and then what would come of it.
						for (let i = 0; i < 400 && !erWriteCalls; i++) await new Promise((r) => setTimeout(r, 5));
						await new Promise((r) => setTimeout(r, 20));
						await drainResets();
					},
				);
			} finally {
				unsub();
			}
			expect(erWriteCalls).toBe(1);
			expect(fired).toEqual([]);
			expect(state.messages.some((m) => /EIO erWrite|Saved Mermaid|Updated Mermaid/i.test(m.text) || m.kind === "error")).toBe(false);
		}

		resetViewState({ readOnly: false });
		let planWriteCalls = 0;
		askHandler = async () => "my-reset-plan";
		await withMockBackend(
			(method) => {
				if (method === "sizes") return {};
				if (method === "write") {
					planWriteCalls++;
					triggerSamePrimaryReset();
					throw new Error("EIO newPlan");
				}
				return null;
			},
			async () => {
				runCommand("new-plan");
				for (let i = 0; i < 400 && !planWriteCalls; i++) await new Promise((r) => setTimeout(r, 5));
				await new Promise((r) => setTimeout(r, 20));
				await drainResets();
			},
		);
		expect(planWriteCalls).toBe(1);
		expect(state.messages.some((m) => /EIO newPlan/i.test(m.text) || m.kind === "error")).toBe(false);

		// 7. Bonus templater ratchet: `createWithText` + `newNoteFromTemplate` reset during `backend.write` reject -> 0 historyChanged, 0 trash, 0 stale error toasts!
		resetViewState({ readOnly: false });
		const { createWithText } = await import("../src/view/templater");
		const tplFired: string[] = [];
		const tplUnsub = historyChanged.listen((p) => tplFired.push(p));
		let tplTrashCalls = 0;
		try {
			await createWithText(
				{
					create: async () => undefined as any,
					write: async () => {
						triggerSamePrimaryReset();
						throw new Error("EIO tplWrite");
					},
					sizes: async () => ({ [`${ROOT}/docs/new.md`]: 0 }),
					trash: async () => {
						tplTrashCalls++;
						return undefined as any;
					},
				},
				`${ROOT}/docs/new.md`,
				"# New\n",
			);
			await drainResets();
		} finally {
			tplUnsub();
		}
		expect(tplTrashCalls).toBe(0);
		expect(tplFired).toEqual([]);

		// 8. C3-P5-3: `buildDocsHeaderMenuItems` hides "Project state…" when `docs/` is RO and keeps it when only `docs/tickets/` is RO!
		resetViewState({ readOnly: false });
		setState((s) => {
			s.workspace = {
				root: ROOT,
				name: "proj",
				folders: [
					{ path: ROOT, name: "proj", primary: true, readOnly: false },
					{ path: `${ROOT}/docs/tickets`, name: "tickets", readOnly: true },
				],
			};
		});
		flush();
		const labelsTicketsOnlyRo = docsPanel
			.buildDocsHeaderMenuItems()
			.filter((e): e is { label: string; run: () => void } => e !== "separator")
			.map((e) => e.label);
		expect(labelsTicketsOnlyRo).not.toContain("New ticket…");
		expect(labelsTicketsOnlyRo).toContain("Project state…");
	});

	test("C3-P6-1, C3-P6-2, C3-P6-3 & C3-P6-4 [REQ-02][REQ-13][CTR-07][STATE-02]: import-mermaid-plan, pickTemplate, createWithText/manageTemplates create-reject, and docAudit microtasks guard workspace resets", async () => {
		const pendingResets: Promise<void>[] = [];
		const triggerSamePrimaryReset = () => {
			const ws = snapshot(state).workspace!;
			pendingResets.push(
				handleRemoteWorkspaceChange(
					{
						root: ws.root,
						name: ws.name,
						folders: (ws.folders ?? []).map((f) => ({ ...f })),
						...(ws.workspaceFile ? { workspaceFile: ws.workspaceFile } : {}),
					},
					"reset",
				).catch(() => {}),
			);
			flush();
		};
		const drainResets = async () => {
			await Promise.all(pendingResets.splice(0));
		};

		// 1. C3-P6-1: `import-mermaid-plan` resets during `backend.write` (resolve & reject) -> 0 historyChanged & 0 stale error/success toasts!
		const { runCommand } = await import("../src/view/commands");
		for (const shouldThrow of [false, true]) {
			resetViewState({ readOnly: false });
			const fired: string[] = [];
			const unsub = historyChanged.listen((p) => fired.push(p));
			let planImportWrites = 0;
			quickPickHandler = async () => ({
				from: "text",
				source: "flowchart TD\n  A[Start] --> B[End]",
				name: "Imported Flow",
			});
			askHandler = async () => "imported-flow";
			try {
				await withMockBackend(
					(method) => {
						if (method === "sizes") return {};
						if (method === "write") {
							planImportWrites++;
							triggerSamePrimaryReset();
							if (shouldThrow) throw new Error("EIO importPlan");
							return { mtime: 1 };
						}
						return null;
					},
					async () => {
						runCommand("import-mermaid-plan");
						await new Promise((r) => setTimeout(r, 40));
						await drainResets();
					},
				);
			} finally {
				unsub();
			}
			expect(planImportWrites).toBe(1);
			expect(fired).toEqual([]);
			expect(state.messages.some((m) => /EIO importPlan|Imported Mermaid|not imported/i.test(m.text) || m.kind === "error")).toBe(false);
		}

		// 2. C3-P6-2: `newNoteFromTemplate` -> `pickTemplate` resets during `loadMarkdownTemplates` (`backend.list`) -> 0 stale QuickPicks!
		resetViewState({ readOnly: false });
		const { createWithText, manageTemplates, newNoteFromTemplate } = await import("../src/view/templater");
		const { DEFAULT_TEMPLATES } = await import("../src/shared/templater");
		let tplQuickPickCalls = 0;
		quickPickHandler = async () => {
			tplQuickPickCalls++;
			return null;
		};
		await withMockBackend(
			(method) => {
				if (method === "list") {
					triggerSamePrimaryReset();
					return [{ name: "custom.md", path: `${ROOT}/docs/templates/custom.md`, kind: "file" }];
				}
				if (method === "read") return { binary: false, text: "# Custom\n" };
				return null;
			},
			async () => {
				await newNoteFromTemplate();
				await drainResets();
			},
		);
		expect(tplQuickPickCalls).toBe(0);

		// 3. C3-P6-3: `createWithText` & `manageTemplates(DEFAULT_TEMPLATES[0])` reset during `api.create` rejection -> no throw, 0 historyChanged, 0 stale error toasts!
		resetViewState({ readOnly: false });
		const createFired: string[] = [];
		const createUnsub = historyChanged.listen((p) => createFired.push(p));
		let createThrew = false;
		try {
			await createWithText(
				{
					create: async () => {
						triggerSamePrimaryReset();
						throw new Error("EACCES tplCreate");
					},
					write: async () => undefined as any,
					sizes: async () => ({}),
					trash: async () => undefined as any,
				},
				`${ROOT}/docs/templates/t.md`,
				"# T\n",
			);
			await drainResets();
		} catch {
			createThrew = true;
		} finally {
			createUnsub();
		}
		expect(createThrew).toBe(false);
		expect(createFired).toEqual([]);

		resetViewState({ readOnly: false });
		const manageFired: string[] = [];
		const manageUnsub = historyChanged.listen((p) => manageFired.push(p));
		let manageCreateCalls = 0;
		try {
			await withMockBackend(
				(method) => {
					if (method === "sizes") return {};
					if (method === "create") {
						manageCreateCalls++;
						triggerSamePrimaryReset();
						throw new Error("EACCES manageCreate");
					}
					return null;
				},
				async () => {
					await manageTemplates(DEFAULT_TEMPLATES[0]);
					await drainResets();
				},
			);
		} finally {
			manageUnsub();
		}
		expect(manageCreateCalls).toBe(1);
		expect(manageFired).toEqual([]);
		expect(state.messages.some((m) => /EACCES manageCreate|Could not save custom template/i.test(m.text) || m.kind === "error")).toBe(false);

		// Also verify `createFileWithText` (`project.ts`) returns false cleanly on `backend.create` rejection across reset!
		resetViewState({ readOnly: false });
		let cftRes: boolean | undefined;
		let cftThrew = false;
		await withMockBackend(
			(method) => {
				if (method === "create") {
					triggerSamePrimaryReset();
					throw new Error("EACCES createFile");
				}
				return null;
			},
			async () => {
				try {
					cftRes = await createFileWithText(`${ROOT}/docs/x.md`, "# X\n");
				} catch {
					cftThrew = true;
				}
				await drainResets();
			},
		);
		expect(cftThrew).toBe(false);
		expect(cftRes as boolean | undefined).toBe(false);

		// 4. C3-P6-4: Every `import("./docAudit")` `.then(...)` microtask in `src/view/projectDocs.ts` checks `sameWorkspace(...)`.
		const projDocsSrc = readSrc("src/view/projectDocs.ts");
		const auditImports = [...projDocsSrc.matchAll(/import\("\.\/docAudit"\)\.then\(([\s\S]{0,140})\)/g)];
		expect(auditImports.length).toBeGreaterThanOrEqual(4);
		for (const m of auditImports) {
			expect(m[1], `docAudit microtask must guard sameWorkspace: ${m[0]}`).toContain("sameWorkspace(");
		}
	});

	test("C3-D12 [CTR-06][CTR-07]: dialogs.tsx test override exposes full DialogQueue.unified API and withMockBackend defaults settings RPC", async () => {
		const dialogsExports = workingDocsDialogsExports();
		for (const key of [
			"currentDialogOverlay",
			"finishDialogOverlay",
			"createFileBrowserState",
			"ask",
			"choose",
			"quickPick",
			"quickPickMany",
			"browseWorkspaceFile",
			"Dialogs",
			"FileBrowserModal",
		] as const) {
			expect(typeof (dialogsExports as any)[key], `dialogs.tsx export ${key}`).toBe("function");
		}
		dialogSuiteActive = false;
		try {
			const pending = dialogsExports.ask("Prompt");
			const ov = dialogsExports.currentDialogOverlay();
			expect(ov).not.toBeNull();
			dialogsExports.finishDialogOverlay(ov!, { button: "OK", value: "accepted" });
			expect(await pending).toBe("accepted");
			expect(dialogsExports.currentDialogOverlay()).toBeNull();
		} finally {
			dialogSuiteActive = true;
			drainTestDialogs();
		}
		await withMockBackend(
			() => null,
			async () => {
				const { backend } = await import("../src/view/backend");
				const loaded = await backend.settings();
				expect(loaded.effective).toEqual(DEFAULT_SETTINGS);
				expect(loaded.effective).not.toBe(DEFAULT_SETTINGS);
			},
		);
	});
});

// =============================================================================
// Links kept in script comments: which places are comments is the language server's to say (ADR 0003)
// =============================================================================

describe("links in script comments follow a rename by the language server's comments [REQ-17]", () => {
	const { session } = sessionModule;
	const server = pinnedServer();
	const OLD = "docs/specs/old-rule.md";
	const NEW = "docs/specs/new-rule.md";
	const SCRIPT = [
		"/* The rule */ and its reasons are in", // 1: the comment goes on past the `*/`, to its `;`
		`   ${OLD} */ and ${OLD}`, // 2
		`   and, last, ${OLD};`, // 3
		'sHelp := "How to read it:', // 4: a string that runs over lines
		`/* ${OLD}`, // 5: in the string
		`${OLD};`, // 6: in the string
		'";', // 7
		`nDays := 1; /* counted as in ../${OLD};`, // 8: a comment after code
		`sPath := "${OLD}";`, // 9
		"",
	];
	const FOLLOWED = SCRIPT.map((line, i) => ([1, 2, 7].includes(i) ? line.replaceAll(OLD, NEW) : line));
	let dir = "";

	beforeAll(async () => {
		const { loadGrammar } = await import("../src/view/editor/textmate");
		const savedFetch = globalThis.fetch;
		const shipped = (name: string) => readFileSync(resolve(REPO_ROOT, "src/view/public", name));
		(globalThis as any).fetch = async (url: string) => new Response(shipped(String(url).includes("onig.wasm") ? "onig.wasm" : "grammar/ssl.tmLanguage.json"));
		try {
			await loadGrammar();
		} finally {
			globalThis.fetch = savedFetch;
		}
	});

	const put = (rel: string, text: string) => {
		mkdirSync(resolve(dir, rel, ".."), { recursive: true });
		writeFileSync(join(dir, rel), text);
	};
	const onDisk = (rel: string) => readFileSync(join(dir, rel), "utf8");

	beforeEach(() => {
		resetViewState();
		dir = realpathSync(mkdtempSync(join(tmpdir(), "ssl-studio-comment-links-")));
		put(NEW, "# Rule\n");
		setState((s) => {
			s.workspace = { root: dir, name: "links", folders: [{ path: dir, name: "links", primary: true, readOnly: false }] };
		});
		flush();
		chooseHandler = (_said, options) => options?.[0] ?? null;
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
		resetViewState();
	});

	/** The real finder over real files; only the window's connection to it is the mock's. */
	const overDisk = <T,>(fn: () => Promise<T>) =>
		withMockBackend((method, args) => {
			if (method === "linksTo") return backendLinksTo(new WorkspaceFiles(dir), String(args[0]));
			if (method === "read") return { path: String(args[0]), text: readFileSync(String(args[0]), "utf8"), binary: false, mtime: 1 };
			if (method === "write") {
				writeFileSync(String(args[0]), String(args[1]));
				return { mtime: 2 };
			}
			if (method === "docs" || method === "namesIn" || method === "files") return [];
			return null;
		}, fn);
	const rename = () => overDisk(() => viewDocs.followRename(join(dir, OLD), join(dir, NEW), []));
	const found = () => overDisk(async () => (await linksTo(join(dir, OLD))).map((link) => [link.line, link.column]));

	/** The view's session with `lexical` answering for the server. */
	async function withServer(lexical: (text: string, ending: string) => Promise<unknown[]>, fn: () => Promise<void>) {
		const client = session.client as any;
		const texts = new Map<string, string>();
		client.notify = (method: string, params: any) => {
			if (method === "textDocument/didOpen") texts.set(params.textDocument.uri, params.textDocument.text);
		};
		client.request = async (method: string, params: any) => {
			if (method === "initialize") return { serverInfo: { name: "starlims-lsp" }, capabilities: { experimental: { ssl: { lexicalTokens: 1 } } } };
			if (method !== "ssl/lexicalTokens") return null;
			const uri = String(params.textDocument.uri);
			return { version: 1, tokens: await lexical(texts.get(uri)!, uri.slice(uri.lastIndexOf("."))) };
		};
		try {
			await session.start(dir);
			await fn();
		} finally {
			delete client.notify;
			delete client.request;
			session.reset();
		}
	}

	/** The same checks whoever says where the comments are. */
	async function followsCommentsOnly(served: boolean) {
		for (const eol of ["\n", "\r\n"]) {
			put("src/Rule.ssl", SCRIPT.join(eol));
			expect(await found()).toEqual([
				[2, 3],
				[2, 3 + OLD.length + 8],
				[3, 14],
				[8, SCRIPT[7]!.indexOf("../")],
			]);
			await rename();
			expect(onDisk("src/Rule.ssl")).toBe(FOLLOWED.join(eol));
		}
		rmSync(join(dir, "src"), { recursive: true });
		// A data source whose body is SQL has SQL's comments, and an SQL file keeps its own reader.
		// Without the server nothing says that the body is SQL: only what is a comment in SSL too is followed.
		const query = (path: string, dashed = path) => `select ID -- see ${dashed}\nfrom SAMPLES /* and\n${path} */ where NOTE = '${OLD}'\n`;
		put("src/Late.ds", query(OLD));
		put("schema/late.sql", `-- ${OLD}\nselect '${OLD}' from SAMPLES\n`);
		await rename();
		expect(onDisk("src/Late.ds")).toBe(query(NEW, served ? NEW : OLD));
		expect(onDisk("schema/late.sql")).toBe(`-- ${NEW}\nselect '${OLD}' from SAMPLES\n`);
	}

	test.skipIf(!server)("by the pinned server's own answers: past a `*/` inside a comment, after code, and never in a string", async () => {
		const lsp = formatter(server!);
		let asked = 0;
		try {
			await withServer((text, ending) => (asked++, lsp.lexical(text, ending)), () => followsCommentsOnly(true));
		} finally {
			lsp.stop();
		}
		expect(asked).toBeGreaterThan(0);
	}, 30_000);

	test("with no server running, by the grammar's comments", async () => {
		session.reset();
		await followsCommentsOnly(false);
	});

	test("a server that runs and does not answer is not waited for", async () => {
		Object.defineProperty(session, "answering", { configurable: true, get: () => false });
		try {
			await withServer(() => new Promise(() => {}), () => followsCommentsOnly(false));
		} finally {
			delete (session as any).answering;
		}
	});

	test("the server's word stands over the grammar's", async () => {
		put("src/Rule.ssl", SCRIPT.join("\n"));
		const second = { kind: "comment", range: { start: { line: 8, character: 0 }, end: { line: 8, character: 99 } } };
		await withServer(async () => [second], async () => {
			expect(await found()).toEqual([[9, 10]]);
		});
	});

	test("what is typed in an open script while the server is asked is kept", async () => {
		put("src/Rule.ssl", `/* ${OLD};\n`);
		const path = join(dir, "src", "Rule.ssl");
		const comment = { kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: OLD.length + 4 } } };
		let confirmed = false;
		let typed = false;
		chooseHandler = (_said, options) => ((confirmed = true), options?.[0] ?? null);
		await withServer(
			async () => {
				if (confirmed && !typed) {
					typed = true;
					const model = documents.get(canonical(path))!.model;
					model.setValue(`${model.getValue()}nTyped := 1;\n`);
				}
				return [comment];
			},
			() =>
				overDisk(async () => {
					await openFile(path);
					await viewDocs.followRename(join(dir, OLD), join(dir, NEW), []);
					expect(typed).toBe(true);
					expect(documents.get(canonical(path))!.model.getValue()).toBe(`/* ${NEW};\nnTyped := 1;\n`);
				}),
		);
	});

	test("no part of the view asks the backend past `linksTo`, and neither reader looks for an SSL comment's end", () => {
		const past = (readdirSync(resolve(REPO_ROOT, "src/view"), { recursive: true }) as string[])
			.filter((file) => /\.tsx?$/.test(file) && readSrc(`src/view/${file}`).includes("backend.linksTo("))
			.map((file) => file.replaceAll("\\", "/"));
		expect(past).toEqual(["linksTo.ts"]);
		const finder = readSrc("src/bun/project.ts");
		const rewriter = readSrc("src/view/projectDocs.ts");
		for (const fn of [
			finder.slice(finder.indexOf("export async function linksTo("), finder.indexOf("export async function namesIn(")),
			rewriter.slice(rewriter.indexOf("function rewriteCodeCommentPaths("), rewriter.indexOf("async function followPaths(")),
		]) {
			expect(fn.length).toBeGreaterThan(500);
			expect(fn).not.toContain('indexOf(";"');
			expect(fn).not.toContain('startsWith("//")');
		}
	});
});

describe("a folder that is not set up as a project", () => {
	test("[REQ-01] is offered it in one quiet line of the Docs panel, which lists the files first, and not where nothing can be written", async () => {
		const g = globalThis as any;
		const asked: string[] = [];
		await withMockBackend(
			(method) => {
				asked.push(method);
				return method === "setupPreview" ? [".ssl-studio/project.toml", "AGENTS.md"] : method === "docs" ? [] : null;
			},
			async () => {
				/** What the panel draws of the offer, or null where it has none. */
				const offer = (configured: boolean, readOnly: boolean) => {
					resetViewState({ readOnly });
					setState((s) => {
						s.project = { ...BASE_PROJECT, configured };
					});
					flush();
					let line: any = null;
					const find = (node: any): void => {
						if (Array.isArray(node)) return node.forEach(find);
						if (!node || typeof node !== "object" || ("when" in (node.props ?? {}) && !node.props.when)) return;
						if (String(node.props?.class ?? "").includes("docs-setup")) line = node;
						find(node.props?.children);
					};
					g.__sslCaptureJsx = true;
					try {
						createRoot((dispose) => (find(docsPanel.Docs()), dispose))();
					} finally {
						delete g.__sslCaptureJsx;
					}
					return line;
				};
				expect(offer(true, false)).toBeNull();
				expect(offer(false, true)).toBeNull();
				const line = offer(false, false);
				const [button] = line.props.children.filter((each: any) => each?.type === "button");
				expect([line.type, line.props.children[0], button.props.children]).toEqual(["p", "Not set up as a project.", "Set up…"]);
				// The loudest button of the window is for what is asked for, not for what is on offer.
				expect(button.props.class).toBe("link");
				const questions: string[] = [];
				chooseHandler = (question: string) => (questions.push(question), null);
				button.props.onClick();
				for (const end = Date.now() + 5000; !questions.length && Date.now() < end; ) await Bun.sleep(5);
				await Bun.sleep(30);
				expect(questions).toHaveLength(1);
				expect(questions[0]).toContain("  .ssl-studio/project.toml\n  AGENTS.md");
				expect(asked).toContain("setupPreview");
				expect(asked).not.toContain("setupProject");
			},
		);
	});

	test("[REQ-01] lacks none of a project's files, so none is named that is not there", async () => {
		const root = mkdtempSync(join(tmpdir(), "ssl-studio-plain-"));
		const listed = async () => (await listDocs(new WorkspaceFiles(root), await readProject(root))).filter((d) => d.group === "project").map((d) => [d.name, d.exists]);
		try {
			expect(await listed()).toEqual([]);
			writeFileSync(join(root, "README.md"), "# Samples\n");
			expect(await listed()).toEqual([["README.md", true]]);
			// A project lacks what it has not.
			mkdirSync(join(root, ".ssl-studio"));
			writeFileSync(join(root, ".ssl-studio", "project.toml"), "");
			expect(await listed()).toEqual([["README.md", true], ["AGENTS.md", false], ["project.toml", true]]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
		const g = globalThis as any;
		await withMockBackend(
			(method) => (method === "docs" ? [] : null),
			async () => {
				/** Whether the panel has a section for them. */
				const section = (configured: boolean) => {
					resetViewState();
					setState((s) => {
						s.project = { ...BASE_PROJECT, configured };
					});
					flush();
					let has = false;
					const find = (node: any): void => {
						if (Array.isArray(node)) return node.forEach(find);
						if (!node || typeof node !== "object" || ("when" in (node.props ?? {}) && !node.props.when)) return;
						if (node.props?.group === "project") has = true;
						find(node.props?.children);
					};
					g.__sslCaptureJsx = true;
					try {
						createRoot((dispose) => (find(docsPanel.Docs()), dispose))();
						return has;
					} finally {
						delete g.__sslCaptureJsx;
					}
				};
				expect([section(false), section(true)]).toEqual([false, true]);
			},
		);
	});

	test("[REQ-02] a folder that is read-only is not offered the files it lacks, and Health says of a file in one what is off there", async () => {
		const g = globalThis as any;
		const [{ ReadOnlyLine }, { Health }] = [await import("../src/view/panels/Rows"), await import("../src/view/panels/Health")];
		const project = ["README.md", "AGENTS.md"].map((name) => ({ path: join(ROOT, name), name, group: "project", exists: name === "README.md" }));
		const walk = (panel: () => unknown, see: (node: any) => void) => {
			const go = (node: any): void => {
				if (Array.isArray(node)) return node.forEach(go);
				if (!node || typeof node !== "object" || ("when" in (node.props ?? {}) && !node.props.when)) return;
				see(node);
				go(node.props?.children);
			};
			g.__sslCaptureJsx = true;
			try {
				createRoot((dispose) => (go(panel()), dispose))();
			} finally {
				delete g.__sslCaptureJsx;
			}
		};
		await withMockBackend(
			(method) => (method === "docs" ? project : null),
			async () => {
				const stop = createRoot((dispose) => (useProject(), dispose));
				try {
					const listed = async (readOnly: boolean) => {
						resetViewState({ readOnly });
						for (let tries = 0; tries < 1000 && !docs().length; tries++) (await Bun.sleep(5), flush());
						let names: string[] = [];
						walk(docsPanel.Docs, ({ props }) => props?.group === "project" && (names = props.files.map((file: { name: string }) => file.name)));
						return names;
					};
					expect([await listed(false), await listed(true)]).toEqual([["README.md", "AGENTS.md"], ["README.md"]]);
					// One folder may be written to and another not: it is said of the file that is in front.
					const lines = (active: string | null, primary = false) => {
						resetViewState({ readOnly: primary });
						setState((s) => {
							s.workspace!.folders!.push({ path: "/shared", name: "shared", primary: false, readOnly: true });
							s.groups = [{ tabs: active ? [active] : [], active }];
						});
						flush();
						let n = 0;
						walk(Health, (node) => node.type === ReadOnlyLine && n++);
						return n;
					};
					expect([lines(join(ROOT, "a.ssl")), lines("/shared/b.ssl"), lines(null), lines(null, true), lines(join(ROOT, "a.ssl"), true)]).toEqual([0, 1, 0, 1, 1]);
				} finally {
					stop();
				}
			},
		);
	});

	test("[REQ-02] a panel of a folder that is read-only says so in one line, with what is off there as its hint", async () => {
		const g = globalThis as any;
		const { ReadOnlyLine } = await import("../src/view/panels/Rows");
		await withMockBackend(
			(method) => (method === "docs" ? [] : null),
			async () => {
				const hints: string[] = [];
				/** What the Docs panel says of it. What it says of groups with nothing in them goes into `hints`. */
				const said = (readOnly: boolean) => {
					resetViewState({ readOnly });
					flush();
					hints.length = 0;
					const lines: any[] = [];
					const find = (node: any): void => {
						if (Array.isArray(node)) return node.forEach(find);
						if (!node || typeof node !== "object" || ("when" in (node.props ?? {}) && !node.props.when)) return;
						if (node.type === ReadOnlyLine) lines.push(node.props);
						if (typeof node.props?.empty === "string") hints.push(node.props.empty);
						find(node.props?.children);
					};
					g.__sslCaptureJsx = true;
					try {
						createRoot((dispose) => (find(docsPanel.Docs()), dispose))();
						return lines.map((props) => ReadOnlyLine(props) as any);
					} finally {
						delete g.__sslCaptureJsx;
					}
				};
				expect(said(false)).toEqual([]);
				expect(hints).toContain("No plans yet. Use New, above, to draw one.");
				const [line, ...more] = said(true);
				expect(more).toEqual([]);
				// There is no New to be used.
				expect(hints).toContain("No plans yet.");
				expect(hints.filter((each) => each.includes("New"))).toEqual([]);
				expect([line.type, line.props.class]).toEqual(["p", "hint panel-read-only"]);
				expect(line.props.title).toContain("Creating and changing them is off");
				// The hint is for the mouse; whoever hears the page hears the same.
				expect(JSON.stringify(line.props.children)).toContain("Creating and changing them is off");
			},
		);
		// The settings pages say what to do instead, in a box. No panel has one.
		for (const panel of readdirSync(resolve(REPO_ROOT, "src/view/panels"))) expect([panel, readSrc(`src/view/panels/${panel}`).includes("panel-ro-banner")]).toEqual([panel, false]);
	});
});
