// Deterministic view-layer, workflow, Read-Only Primary, Docs panel, RowMenu,
// 27-theme WCAG AA contrast, and source-invariant assurance tests for
// Working Documents, Tickets & Exports.
// Spec: docs/features/working-documents-tickets-and-exports.md
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flush } from "solid-js";
import { BOUNDARY, contrast, TEXT } from "../src/shared/contrast";
import { normalizeMenuEntries, placeMenu, placeSubmenu } from "../src/shared/contextMenu";
import { applyMultiSelectClick } from "../src/shared/docSelection";
import { checkTables } from "../src/shared/docTables";
import { withFrontMatter } from "../src/shared/frontMatter";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { docsExportCapabilities, isActiveWorkDoc } from "../src/shared/projectDocs";
import { DEFAULT_SETTINGS, type DocFile, type Project } from "../src/shared/protocol";
import { foldedFrom, moveIndex, treeStep, typeAhead, withFold } from "../src/view/panels/rowMoves";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";

const REPO_ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// Save/restore globals so tests never pollute other files.
const origWindow = (globalThis as any).window;
const origDocument = (globalThis as any).document;
const origLocation = (globalThis as any).location;
const origLocalStorage = (globalThis as any).localStorage;
const origSelf = (globalThis as any).self;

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
		createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {}, click() {}, remove() {}, getContext: () => null }),
		querySelector: () => null,
		querySelectorAll: () => [],
	};
} else if (typeof (globalThis as any).document.querySelector !== "function") {
	(globalThis as any).document.querySelector = () => null;
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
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

let askHandler: (prompt: string, initial?: string) => Promise<string | null> | string | null = () => null;
let chooseHandler: (prompt: string, options?: string[], opts?: any) => Promise<string | null> | string | null = () => null;
let quickPickHandler: (options: any) => Promise<any> | any = () => null;
mock.module(resolve(REPO_ROOT, "src/view/dialogs.tsx"), () => ({
	ask: async (prompt: string, initial?: string) => askHandler(prompt, initial),
	choose: async (prompt: string, options?: string[], opts?: any) => chooseHandler(prompt, options, opts),
	quickPick: async (options: any) => quickPickHandler(options),
	quickPickMany: async () => null,
	browseWorkspaceFile: async () => null,
}));

const { connect } = await import("../src/view/backend");
const { canonical, dismiss, documents, isPrimaryReadOnly, isWorkspaceSettingsReadOnly, openFile, setState, state } = await import("../src/view/state");
const { useDocAudit, docAuditData } = await import("../src/view/docAudit");
const { docs, useProject } = await import("../src/view/project");
const { recall, remember } = await import("../src/view/graph/canvas");
const viewDocs = await import("../src/view/projectDocs");
const docsPanel = await import("../src/view/panels/Docs");

afterAll(() => {
	if (origWindow === undefined) delete (globalThis as any).window;
	else (globalThis as any).window = origWindow;
	if (origDocument === undefined) delete (globalThis as any).document;
	else (globalThis as any).document = origDocument;
	if (origLocation === undefined) delete (globalThis as any).location;
	else (globalThis as any).location = origLocation;
	if (origLocalStorage === undefined) delete (globalThis as any).localStorage;
	else (globalThis as any).localStorage = origLocalStorage;
	if (origSelf === undefined) delete (globalThis as any).self;
	else (globalThis as any).self = origSelf;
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
					const result = await handler(call.method, call.args);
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
	for (const n of [...state.messages]) dismiss(n.id);
	for (const doc of [...documents.values()]) {
		if (!doc.binary) doc.model.dispose();
	}
	documents.clear();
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
		s.settings = { ...DEFAULT_SETTINGS };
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
			const head = src.slice(idx, idx + 280);
			expect(head, `${fnName} guards read-only`).toMatch(/isPrimaryReadOnly\(\)|isPathReadOnly\(/);
		}
	});

	test("B6 [REQ-08][ERR-02]: setActiveTicket refuses RO workspace settings and does NOT toast success if saveSetting fails", async () => {
		// Case 1: read-only workspace settings -> rejects before calling saveSetting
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
		expect(rpcCalls).toBe(0);
		expect(state.messages.some((n) => n.text.includes("Active ticket set to"))).toBe(false);
		expect(state.messages.some((n) => n.kind === "error")).toBe(true);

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
		expect(state.messages.some((n) => n.text.includes("Active ticket set to"))).toBe(false);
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
		expect(fn).toContain("root() !== startRoot");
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
		expect(saveDocx).toContain("state.workspace.root !== startRoot");

		const impLegacy = src.slice(src.indexOf("export async function importLegacyDoc("), src.indexOf("export async function importDocxDrop("));
		expect(impLegacy).toContain("const startRoot = root()");
		expect(impLegacy).toContain("root() !== startRoot");

		const impDrop = src.slice(src.indexOf("export async function importDocxDrop("), src.indexOf("export async function onboardBrownfieldWorkspace("));
		expect(impDrop).toContain("const startRoot = root()");
		expect(impDrop).toContain("root() !== startRoot");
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
		expect(docsSrc).toContain("docsExportCapabilities");
		// Read-only Primary must still expose Release Readiness in Docs panel header
		const headerStart = docsSrc.indexOf('<div class="panel-title">');
		const headerEnd = docsSrc.indexOf('<Show when={state.project?.description}>');
		const header = docsSrc.slice(headerStart, headerEnd);
		expect(header).toContain("openReleaseReadiness()");
		// Must not wrap Release Readiness solely inside !isPrimaryReadOnly() without a fallback RO menu
		const roMenuCount = (header.match(/openReleaseReadiness\(\)/g) ?? []).length;
		expect(roMenuCount).toBeGreaterThanOrEqual(2);
	});

	test("WCAG AA 27-theme contrast [REQ-02][REQ-03][REQ-04]: Docs badges, archived pill, tone-off labels, and project-file-meta pass >= 4.5:1 across all 27 themes", () => {
		const css = readSrc("src/view/style.css");

		// Verify fixed CSS rules remove sub-AA opacity reductions & muted-on-muted archived badge
		const archRule = css.slice(css.indexOf(".doc-archived-badge {"), css.indexOf("}", css.indexOf(".doc-archived-badge {")) + 1);
		expect(archRule).toContain("color: var(--fg)");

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
			expect(contrast(s.accent, mix(s.accent, 8, s.sideBg)), `${name} .doc-release-pill`).toBeGreaterThanOrEqual(TEXT);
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
		const start = css.indexOf("@container docs (max-width: 380px)");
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

		// Verify commands.ts and MarkdownInspector.tsx gate exports with docsExportCapabilities
		const cmdSrc = readSrc("src/view/commands.ts");
		expect(cmdSrc).toContain("docsExportCapabilities");
		const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");
		expect(inspSrc).toContain("docsExportCapabilities");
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
			expect(fn, `${startNeedle} checks root !== startRoot`).toMatch(/root(?:\(\))? !== startRoot/);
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
		expect(expDoc).toContain("!== startRoot");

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

	test("D10 [CTR-07][STATE-02]: Docs.tsx bulkBundleOrRtm guards startRoot across quickPick before exporting", () => {
		const docsSrc = readSrc("src/view/panels/Docs.tsx");
		const s = docsSrc.indexOf("const bulkBundleOrRtm = async () => {");
		const e = docsSrc.indexOf("const bulkArchive = async () => {", s);
		expect(s).toBeGreaterThan(-1);
		expect(e).toBeGreaterThan(s);
		const block = docsSrc.slice(s, e);
		expect(block).toContain("startRoot");
		expect(block).toContain("!== startRoot");
		expect(block.indexOf("startRoot")).toBeLessThan(block.indexOf("await quickPick"));
		expect(block.indexOf("!== startRoot")).toBeGreaterThan(block.indexOf("await quickPick"));
		expect(block.indexOf("!== startRoot")).toBeLessThan(block.indexOf("exportReleaseBundle("));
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
			expect(fn, `${startNeedle} guards !== startRoot/wsRoot`).toMatch(/!== (?:startRoot|wsRoot)/);
		}

		// P3: saveExportFile uses static inApp and guards browser fallback after async content()
		const saveExp = pdSrc.slice(
			pdSrc.indexOf("async function saveExportFile("),
			pdSrc.indexOf("async function rasterizeVectorAndWebpImagesForDocx("),
		);
		expect(saveExp).not.toContain('await import("./backend")');
		expect(saveExp.lastIndexOf("!== startRoot")).toBeGreaterThan(saveExp.indexOf("fallbackDest"));

		// P3: Docs.tsx bulk loops break cleanly if workspace switches mid-batch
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
			expect(fn, `${startNeedle} breaks mid-loop on root switch`).toContain("if (state.workspace?.root !== startRoot) break;");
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
			["const askAgentToReconcile = () => {", "const [filter, setFilter]"],
		] as const) {
			const s = docsSrc.indexOf(startNeedle);
			const e = docsSrc.indexOf(endNeedle, s);
			expect(s, `${startNeedle} exists`).toBeGreaterThan(-1);
			expect(e, `${endNeedle} exists`).toBeGreaterThan(s);
			const fn = docsSrc.slice(s, e);
			expect(fn, `${startNeedle} guards root switch`).toMatch(/!== (?:startRoot|root)/);
		}
		// Tag onMenu guards startRoot after chooseFromMenu
		const tagMenuStart = docsSrc.indexOf("const RENAME_TAG =");
		const tagMenuEnd = docsSrc.indexOf("</Row>", tagMenuStart);
		expect(docsSrc.slice(tagMenuStart - 160, tagMenuEnd)).toContain("!== startRoot");

		// archiveAllDoneTickets & bulkArchive guard activeTicket clear and post-loop state/notify on root switch
		const archAll = docsSrc.slice(
			docsSrc.indexOf("async function archiveAllDoneTickets("),
			docsSrc.indexOf("async function rowMenu("),
		);
		expect(archAll).toMatch(/state\.workspace\?\.root === root[\s\S]*?saveSetting\(\{ activeTicket: null \}/);
		expect(archAll.slice(archAll.lastIndexOf("if (archived) {") - 80, archAll.lastIndexOf("if (archived) {"))).toContain("!== root");

		const bulkArch = docsSrc.slice(
			docsSrc.indexOf("const bulkArchive = async () => {"),
			docsSrc.indexOf("const focusedTicketPaths ="),
		);
		expect(bulkArch).toMatch(/state\.workspace\?\.root === root[\s\S]*?saveSetting\(\{ activeTicket: null \}/);
		expect(bulkArch.slice(bulkArch.lastIndexOf("if (archivedOriginals.size)") - 80, bulkArch.lastIndexOf("if (archivedOriginals.size)"))).toContain("!== root");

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
			expect(fn, `${startNeedle} checks !== startRoot`).toContain("!== startRoot");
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
		expect(renameTag.slice(renameTag.lastIndexOf("if (changedCount)") - 80, renameTag.lastIndexOf("if (changedCount)"))).toContain("!== startRoot");

		const setActive = pdSrc.slice(
			pdSrc.indexOf("export async function setActiveTicket("),
			pdSrc.indexOf("export async function pickActiveTicket("),
		);
		expect(setActive).toContain("startRoot");
		expect(setActive).toContain("!== startRoot");

		const fp = pdSrc.slice(
			pdSrc.indexOf("async function followPaths("),
			pdSrc.indexOf("async function followPlanPaths("),
		);
		expect(fp).toContain("if (!state.workspace || root() !== wsRoot) return;");
		expect(fp).not.toContain("if (before === null || !state.workspace || root() !== wsRoot) continue;");
	});
});

// =============================================================================
// 2. Pairwise Matrix 2 — Host x PrimaryRO x WsSettingsRO x DocKind x HasFolder
// =============================================================================

describe("2. Pairwise Matrix 2 — Read-Only Primary, Host & Action Gating [ERR-02][CTR-06][REQ-08][REQ-20][REQ-21]", () => {
	const MATRIX_2 = [
		{ host: "browser", primaryRO: false, wsSettingsRO: true, docKind: "catalog", hasFolder: false },
		{ host: "app", primaryRO: true, wsSettingsRO: false, docKind: "spec", hasFolder: true },
		{ host: "app", primaryRO: false, wsSettingsRO: true, docKind: "ticket", hasFolder: true },
		{ host: "browser", primaryRO: true, wsSettingsRO: false, docKind: "readme", hasFolder: false },
		{ host: "browser", primaryRO: false, wsSettingsRO: false, docKind: "ticket", hasFolder: false },
		{ host: "app", primaryRO: true, wsSettingsRO: true, docKind: "readme", hasFolder: true },
		{ host: "browser", primaryRO: false, wsSettingsRO: true, docKind: "spec", hasFolder: false },
		{ host: "app", primaryRO: true, wsSettingsRO: false, docKind: "catalog", hasFolder: true },
		{ host: "browser", primaryRO: false, wsSettingsRO: true, docKind: "readme", hasFolder: true },
		{ host: "app", primaryRO: true, wsSettingsRO: true, docKind: "ticket", hasFolder: false },
	] as const;

	test.each(MATRIX_2)("row %#: %o", ({ host, primaryRO, wsSettingsRO, docKind, hasFolder }) => {
		const inApp = host === "app";
		const caps = docsExportCapabilities({ inApp, primaryReadOnly: primaryRO, workspaceSettingsReadOnly: wsSettingsRO });
		// Read-only Release Readiness & Copy/Print are ALWAYS available (Q2)
		expect(caps.canReadiness).toBe(true);
		expect(caps.canCopyOrPrint).toBe(true);
		expect(caps.canWriteWorkspace).toBe(!primaryRO);
		expect(caps.canExportDocx).toBe(!primaryRO);
		expect(caps.canExportTextOrHtml).toBe(!inApp || !primaryRO);
		expect(caps.canSetActiveTicket).toBe(!wsSettingsRO);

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
		expect(state.messages.some((m) => m.text.includes("Active ticket set to LIMS-77"))).toBe(true);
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
		expect(pdSrc).toContain("DOMPurify.sanitize");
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
