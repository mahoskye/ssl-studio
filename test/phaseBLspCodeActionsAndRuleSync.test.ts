// Phase B (ADR 0059) assurance tests:
// 1. 1:1 rule-code sync between DIAGNOSTIC_HINTS and starlims-lsp's canonical codes
// 2. Capability-gated LSP 3.16 provider helpers & behavioral LspSession / provider tests
// 3. Single-doc URI confinement, atomic WorkspaceEdit, disabled-action, range, cancellation & capability-reset ratchets
// 4. Behavioral ReviewView mount tests (CRLF EOL sync, Quick Fix check refresh, non-resurrecting note handoff,
//    synchronous isQuickFixing re-entry lock, debounce stale clear, Ctrl+Z restore, Tidy Step 5 disableQuickFix)
// 5. Behavioral Command Palette `fixAllActiveSslDocument` tests + 27-theme WCAG AA contrast sweep
// 6. Live JSON-RPC stdio round-trip against the pinned starlims-lsp (when present)
import { afterAll, describe, expect, mock, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import { createFrameReader, frame } from "../src/bun/frames";
import { LSP_PIN } from "../src/bun/tools";
import { DIAGNOSTIC_HINT_CODES, diagnosticFixHint, formatDiagnosticsForPrompt } from "../src/shared/sslStarterPack";
import { allOklchThemes, studioVars } from "../src/shared/oklchTheme";
import { contrast, TEXT } from "../src/shared/contrast";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";
import { applyTextEdits } from "../src/view/lsp/edits";
import lspCodeList from "./data/lsp-diagnostic-codes.json";
import { pinnedServer } from "./pinnedFormatter";

function parseHexRgb(hex: string): [number, number, number] {
	const raw = hex.replace("#", "").trim();
	const norm = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw.slice(0, 6);
	const n = parseInt(norm, 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mixHex(fgHex: string, fgPct: number, bgHex: string): string {
	const [fr, fg, fb] = parseHexRgb(fgHex);
	const [br, bg, bb] = parseHexRgb(bgHex);
	const t = fgPct / 100;
	const ch = (a: number, b: number) => Math.round(a * t + b * (1 - t)).toString(16).padStart(2, "0");
	return `#${ch(fr, br)}${ch(fg, bg)}${ch(fb, bb)}`;
}

// Save and restore any globals touched so 3-OS alphabetical CI runs stay isolated.
const GLOBAL_KEYS = [
	"window",
	"document",
	"self",
	"localStorage",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"Element",
	"HTMLElement",
	"ResizeObserver",
] as const;
const savedGlobals: [string, boolean, unknown][] = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);

const memStorage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
	(globalThis as any).localStorage = {
		getItem: (k: string) => memStorage.get(k) ?? null,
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
		location: { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:0" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
}
if (typeof (globalThis as any).document === "undefined") {
	const body = { style: {}, dataset: {}, isConnected: true, contains: () => false, focus() {} };
	(globalThis as any).document = {
		body,
		activeElement: body,
		documentElement: { dataset: {}, style: {} },
		createElement: () => ({ style: {}, dataset: {}, classList: { contains: () => false }, contains: () => false, focus() {} }),
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
}
if (typeof (globalThis as any).self === "undefined") (globalThis as any).self = globalThis;
if (typeof (globalThis as any).Element === "undefined") (globalThis as any).Element = class {};
if (typeof (globalThis as any).HTMLElement === "undefined") (globalThis as any).HTMLElement = class {};
if (typeof (globalThis as any).requestAnimationFrame === "undefined") {
	(globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0) as unknown as number;
	(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
}
if (typeof (globalThis as any).ResizeObserver === "undefined") {
	(globalThis as any).ResizeObserver = class {
		observe() {}
		disconnect() {}
	};
}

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

class FakeUri {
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
		return new FakeUri("file", p.replace(/\\/g, "/"));
	}
	static parse(raw: string) {
		if (raw.startsWith("file://")) {
			const decoded = decodeURI(raw.slice("file://".length));
			return new FakeUri("file", decoded);
		}
		const idx = raw.indexOf(":");
		return idx >= 0 ? new FakeUri(raw.slice(0, idx), raw.slice(idx + 1)) : new FakeUri("file", raw);
	}
	static from(parts: { scheme: string; path?: string }) {
		return new FakeUri(parts.scheme, parts.path ?? "/");
	}
}

const registeredProviders: Record<string, any> = {};
const registeredCommands: Record<string, (accessor: unknown, ...args: any[]) => void> = {};
const createdModels = new Map<string, any>();
let nextSynthModelId = 0;
let lastDiffModels: { original: any; modified: any } | null = null;

function createFakeModel(text: string, language = "ssl", uri?: FakeUri, initialVersion = 1): any {
	const modelUri = uri ?? new FakeUri("inmemory", `/phase-b-${++nextSynthModelId}`);
	let eol = text.includes("\r\n") ? "\r\n" : "\n";
	let value = text;
	let version = initialVersion;
	let altVersion = initialVersion;
	let disposed = false;
	const undoStack: { value: string; altVersion: number }[] = [];
	const changeListeners = new Set<() => void>();
	const disposeListeners = new Set<() => void>();
	const lines = () => value.split(/\r?\n/);

	const model = {
		uri: modelUri,
		getLanguageId: () => language,
		getValue: () => value,
		setValue: (next: string) => {
			undoStack.push({ value, altVersion });
			value = next.replace(/\r?\n/g, eol);
			version++;
			altVersion = version;
			for (const fn of [...changeListeners]) fn();
		},
		getVersionId: () => version,
		getAlternativeVersionId: () => altVersion,
		getEOL: () => eol,
		getEndOfLineSequence: () => (eol === "\r\n" ? 1 : 0),
		setEOL: (seq: number) => {
			const nextEol = seq === 1 ? "\r\n" : "\n";
			if (nextEol !== eol) {
				eol = nextEol;
				value = value.replace(/\r?\n/g, eol);
			}
		},
		getLineCount: () => lines().length,
		getLinesContent: () => lines(),
		getLineContent: (ln: number) => lines()[ln - 1] ?? "",
		getLineMaxColumn: (ln: number) => (lines()[ln - 1]?.length ?? 0) + 1,
		getFullModelRange: () => {
			const ls = lines();
			return new FakeRange(1, 1, ls.length, (ls[ls.length - 1]?.length ?? 0) + 1);
		},
		getValueLength: () => value.length,
		getValueInRange: () => value,
		getPositionAt: (offset: number) => {
			const before = value.slice(0, offset).split("\n");
			return { lineNumber: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
		},
		validateRange: (r: FakeRange) => {
			const ls = lines();
			const maxLine = Math.max(1, ls.length);
			const clampLine = (l: number) => Math.max(1, Math.min(maxLine, Math.trunc(l)));
			const sl = clampLine(r.startLineNumber);
			const el = clampLine(r.endLineNumber);
			const sc = Math.max(1, Math.min((ls[sl - 1]?.length ?? 0) + 1, Math.trunc(r.startColumn)));
			const ec = Math.max(1, Math.min((ls[el - 1]?.length ?? 0) + 1, Math.trunc(r.endColumn)));
			return sl > el || (sl === el && sc > ec) ? new FakeRange(el, ec, sl, sc) : new FakeRange(sl, sc, el, ec);
		},
		pushStackElement: () => {},
		pushEditOperations: (_sel: any, edits: { range?: FakeRange; text: string }[]) => {
			if (edits.length) {
				undoStack.push({ value, altVersion });
				const toOff = (lineNumber: number, column: number) => {
					let off = 0;
					let ln = 1;
					while (ln < lineNumber && off < value.length) {
						const nl = value.indexOf("\n", off);
						if (nl < 0) return value.length;
						off = nl + 1;
						ln++;
					}
					return Math.min(value.length, off + Math.max(0, column - 1));
				};
				const sorted = [...edits].sort((a, b) => {
					const ar = a.range;
					const br = b.range;
					if (!ar || !br) return 0;
					return br.startLineNumber - ar.startLineNumber || br.startColumn - ar.startColumn;
				});
				for (const ed of sorted) {
					const norm = ed.text.replace(/\r?\n/g, eol);
					if (ed.range) {
						const s = toOff(ed.range.startLineNumber, ed.range.startColumn);
						const e = toOff(ed.range.endLineNumber, ed.range.endColumn);
						value = value.slice(0, s) + norm + value.slice(e);
					} else {
						value = norm;
					}
				}
				version++;
				altVersion = version;
				for (const fn of [...changeListeners]) fn();
			}
			return null;
		},
		// Test helper simulating Ctrl+Z undo restoring exact alternativeVersionId.
		_undo: () => {
			const prev = undoStack.pop();
			if (!prev) return;
			value = prev.value;
			version++;
			altVersion = prev.altVersion;
			for (const fn of [...changeListeners]) fn();
		},
		_bumpVersion: () => {
			version++;
			altVersion = version;
		},
		onDidChangeContent: (fn: () => void) => {
			changeListeners.add(fn);
			return { dispose: () => void changeListeners.delete(fn) };
		},
		onWillDispose: (fn: () => void) => {
			disposeListeners.add(fn);
			return { dispose: () => void disposeListeners.delete(fn) };
		},
		getOptions: () => ({ insertSpaces: false, tabSize: 4 }),
		onDidChangeOptions: () => ({ dispose() {} }),
		isDisposed: () => disposed,
		dispose: () => {
			if (disposed) return;
			disposed = true;
			for (const fn of [...disposeListeners]) fn();
			createdModels.delete(modelUri.toString());
		},
	};
	createdModels.set(modelUri.toString(), model);
	return model;
}

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

const makeSideEditor = () => ({
	getContribution: () => null,
	createContextKey: () => ({ set() {}, reset() {} }),
	focus: () => {},
	getDomNode: () => null,
	onDidChangeModelDecorations: () => ({ dispose() {} }),
	onMouseMove: () => ({ dispose() {} }),
	onMouseLeave: () => ({ dispose() {} }),
});

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: FakeRange,
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: FakeUri,
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256, chord: (a: number, b: number) => (a << 16) | b },
	KeyCode: {},
	languages: noopProxy({
		CompletionItemKind: {
			Text: 1,
			Method: 2,
			Function: 3,
			Constructor: 4,
			Field: 5,
			Variable: 6,
			Class: 7,
			Interface: 8,
			Module: 9,
			Property: 10,
			Unit: 11,
			Value: 12,
			Enum: 13,
			Keyword: 14,
			Snippet: 15,
			Color: 16,
			File: 17,
			Reference: 18,
			Folder: 19,
			EnumMember: 20,
			Constant: 21,
			Struct: 22,
			Event: 23,
			Operator: 24,
			TypeParameter: 25,
		},
		DocumentHighlightKind: { Text: 0, Read: 1, Write: 2 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
		registerCodeActionProvider: (_lang: string, provider: any, metadata?: any) => {
			registeredProviders.codeAction = { provider, metadata };
			return { dispose() {} };
		},
		registerDocumentHighlightProvider: (_lang: string, provider: any) => {
			registeredProviders.documentHighlight = provider;
			return { dispose() {} };
		},
		registerSelectionRangeProvider: (_lang: string, provider: any) => {
			registeredProviders.selectionRange = provider;
			return { dispose() {} };
		},
	}),
	editor: noopProxy({
		createModel: (text: string, lang?: string, uri?: FakeUri) => createFakeModel(text, lang ?? "plaintext", uri),
		createDiffEditor: () => {
			const origEd = makeSideEditor();
			const modEd = makeSideEditor();
			return {
				setModel: (pair: { original: any; modified: any }) => {
					lastDiffModels = pair;
				},
				getOriginalEditor: () => origEd,
				getModifiedEditor: () => modEd,
				onDidUpdateDiff: () => ({ dispose() {} }),
				getLineChanges: () => [],
				updateOptions: () => {},
				layout: () => {},
				dispose: () => {},
			};
		},
		registerCommand: (id: string, run: (accessor: unknown, ...args: any[]) => void) => {
			registeredCommands[id] = run;
			return { dispose() {} };
		},
		getModels: () => [...createdModels.values()],
		getModel: (uri: FakeUri) => createdModels.get(uri.toString()) ?? null,
		setModelMarkers: () => {},
	}),
}));

mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module("../src/view/editor/markdownLive.worker.ts?worker", () => ({ default: class {} }));

const sessionMod = await import("../src/view/lsp/session");
const {
	FIX_ALL_IN_FILE,
	LspSession,
	flattenLspSelectionRange,
	hasCodeActionCapability,
	hasDocumentHighlightCapability,
	hasFixAllCapability,
	hasSelectionRangeCapability,
	pickSourceFixAllResult,
	registerProviders,
	session,
	toMonacoHighlightKind,
	translateLspCodeActions,
} = sessionMod;

const {
	ReviewView,
	canShowFixWithAgent,
	canShowQuickFix,
	closeReview,
	openReview,
	refreshSslProposalChecks,
} = await import("../src/view/editor/Review");
const { canonical, documents, setState, state } = await import("../src/view/state");
const { commands, fixAllActiveSslDocument, installKeys } = await import("../src/view/commands");

function fakeModel(uriStr: string, text: string, versionId = 1): any {
	return createFakeModel(text, "ssl", FakeUri.parse(uriStr), versionId);
}

/** Walks captured JSX nodes (`__sslCaptureJsx`) and returns all matching elements. */
function findJsx(node: any, pred: (n: any) => boolean, out: any[] = []): any[] {
	if (!node) return out;
	if (Array.isArray(node)) {
		for (const item of node) findJsx(item, pred, out);
		return out;
	}
	if (typeof node === "object" && "type" in node && "props" in node) {
		if (pred(node)) out.push(node);
		const children = node.props?.children;
		if (children !== undefined) findJsx(children, pred, out);
		const fallback = node.props?.fallback;
		if (fallback !== undefined) findJsx(fallback, pred, out);
	}
	return out;
}

afterAll(() => {
	(globalThis as any).__sslCaptureJsx = false;
	closeReview();
	for (const [key, had, val] of savedGlobals) {
		if (had) (globalThis as any)[key] = val;
		else delete (globalThis as any)[key];
	}
});

describe("ADR 0059: DIAGNOSTIC_HINTS 1:1 sync with starlims-lsp canonical rule codes", () => {
	test("all synced canonical rule slugs return actionable STARLIMS 12 repair hints and old bogus slugs are absent", () => {
		expect(DIAGNOSTIC_HINT_CODES.length).toBeGreaterThanOrEqual(75);
		for (const code of DIAGNOSTIC_HINT_CODES) {
			const hint = diagnosticFixHint(code);
			expect(hint).toBeTruthy();
			expect(hint!.length).toBeGreaterThan(15);
		}

		// Previously drifted slugs must NOT linger as dead keys.
		for (const oldWrong of [
			"missing_exitcase",
			"exitcase_not_last",
			"try_missing_handler",
			"control_flow_in_finally",
			"default_on_declare",
			"default_order",
			"builtin_class_createudobject",
			"class_instantiation_parens",
			"dot_member_access",
			"equals_string_prefix",
			"unqualified_class_field",
			"legacy_error_resume",
		]) {
			expect(diagnosticFixHint(oldWrong)).toBeNull();
		}

		// Canonical starlims-lsp replacements must all resolve.
		for (const canonicalCode of [
			"prefer_exitcase",
			"exitcase_last_in_branch",
			"try_requires_handler",
			"return_in_finally",
			"exitfor_in_finally",
			"exitwhile_in_finally",
			"loop_in_finally",
			"default_on_declare_line",
			"default_after_parameters",
			"parameters_first",
			"createudobject_builtin_misuse",
			"class_instantiation_curly",
			"dot_property_access",
			"equals_vs_strict_equals",
			"equals_empty_string",
			"unqualified_field_read",
			"unqualified_field_assignment",
			"deprecated_keyword",
			"mixed_error_handling_families",
			"comment_termination",
			"comment_runs_into_code",
			"missing_semicolon",
			"glued_logical_operator",
			"duplicate_procedure",
			"unknown_procedure",
			"unknown_method",
			"datasource_repeated_parameters",
			"builder_directive_left_in_sql",
			"endfor_invalid",
			"endclass_invalid",
			"sql_injection",
			"datasource_sql_question_placeholder",
		]) {
			expect(diagnosticFixHint(canonicalCode)).toBeTruthy();
		}

		// Source "ssl-lsp" (what starlims-lsp actually emits) marks prompt header as STARLIMS-LSP even on untitled names.
		const formatted = formatDiagnosticsForPrompt(
			[{ line: 2, column: 1, severity: 1, code: "dot_property_access", source: "ssl-lsp", message: "Use ':'" }],
			"untitled:1",
		);
		expect(formatted).toContain("LIVE STARLIMS-LSP DIAGNOSTICS FOR untitled:1");
		expect(formatted).toContain("colon notation (oObj:Prop)");
	});

	// The server's own list, from internal/providers/diagnostic_codes.go at the tag of the version. It is taken anew with
	// each version: every `= "name"` in that file.
	test("every key in DIAGNOSTIC_HINT_CODES is a code of the pinned starlims-lsp, verbatim", () => {
		expect(lspCodeList.version).toBe(LSP_PIN);
		const lspCodes = new Set(lspCodeList.codes);
		expect(lspCodes.size).toBeGreaterThanOrEqual(150);
		const unknown = DIAGNOSTIC_HINT_CODES.filter((c) => !lspCodes.has(c));
		expect(unknown).toEqual([]);
	});
});

describe("ADR 0059: capability gating, single-doc safety & LSP 3.16 -> Monaco translation contracts", () => {
	test("[REQ-04] capability helpers read what the server announces, handle empty kinds [] and sub-kinds", () => {
		// Nothing announced: no server yet, or one that has stopped
		expect(hasCodeActionCapability({})).toBe(false);
		expect(hasFixAllCapability({})).toBe(false);
		expect(hasDocumentHighlightCapability({})).toBe(false);
		expect(hasSelectionRangeCapability({})).toBe(false);

		// Boolean true capabilities
		expect(hasCodeActionCapability({ codeActionProvider: true })).toBe(true);
		expect(hasFixAllCapability({ codeActionProvider: true })).toBe(true);
		expect(hasDocumentHighlightCapability({ documentHighlightProvider: true })).toBe(true);
		expect(hasSelectionRangeCapability({ selectionRangeProvider: true })).toBe(true);

		// CodeActionOptions kind filtering (including explicit empty [] and sub-kinds like source.fixAll.ssl)
		expect(hasFixAllCapability({ codeActionProvider: { codeActionKinds: ["quickfix", "source.fixAll"] } })).toBe(true);
		expect(hasFixAllCapability({ codeActionProvider: { codeActionKinds: ["source.fixAll.ssl"] } })).toBe(true);
		expect(hasFixAllCapability({ codeActionProvider: { codeActionKinds: ["source"] } })).toBe(true);
		expect(hasFixAllCapability({ codeActionProvider: { codeActionKinds: ["quickfix"] } })).toBe(false);
		expect(hasFixAllCapability({ codeActionProvider: { codeActionKinds: [] } })).toBe(false);
		expect(hasFixAllCapability({ codeActionProvider: {} })).toBe(true);
	});

	test("toMonacoHighlightKind maps LSP 1/2/3 -> Monaco 0/1/2 (Text/Read/Write)", () => {
		expect(toMonacoHighlightKind(1)).toBe(0);
		expect(toMonacoHighlightKind(2)).toBe(1);
		expect(toMonacoHighlightKind(3)).toBe(2);
		expect(toMonacoHighlightKind(undefined)).toBe(0);
	});

	test("flattenLspSelectionRange converts nested parent chains innermost->outermost, drops invalid/inverted ranges, and breaks cycles", () => {
		const chain = {
			range: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } },
			parent: {
				// Inverted range must be skipped without crashing.
				range: { start: { line: 2, character: 10 }, end: { line: 2, character: 2 } },
				parent: {
					range: { start: { line: 0, character: 0 }, end: { line: 5, character: 9 } },
				},
			},
		};
		const flat = flattenLspSelectionRange(chain);
		expect(flat.length).toBe(2);
		expect(flat[0]!.range).toEqual(new FakeRange(3, 5, 3, 9));
		expect(flat[1]!.range).toEqual(new FakeRange(1, 1, 6, 10));

		// Cyclic response must terminate without hanging.
		const a: any = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } };
		const b: any = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } }, parent: a };
		a.parent = b;
		expect(flattenLspSelectionRange(a).length).toBe(2);
	});

	test("[P1-3][P1-4] translateLspCodeActions confines edits to the open model and rejects disabled, external, .git, scratch, resource-op, and malformed edits atomically", () => {
		const model = fakeModel("file:///ws/script.ssl", ":if bOk;\n:ENDIF;\n");
		const raw = [
			// Valid preferred quickfix on same model.
			{
				title: "Uppercase ':if' to ':IF'",
				kind: "quickfix",
				isPreferred: true,
				diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, severity: 1, code: "keyword_uppercase", message: "Uppercase" }],
				edit: { changes: { "file:///ws/script.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] } },
			},
			// Disabled CodeAction must never be exposed.
			{
				title: "Disabled action",
				kind: "quickfix",
				disabled: { reason: "Not supported here" },
				edit: { changes: { "file:///ws/script.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] } },
			},
			// External file outside workspace (even if isReadOnlyPath returns false!) must be rejected.
			{
				title: "Escape workspace to /etc/hosts",
				kind: "quickfix",
				edit: { changes: { "file:///etc/hosts": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "x" }] } },
			},
			// Cross-file edit targeting another file in workspace must be rejected.
			{
				title: "Edit sibling file",
				kind: "quickfix",
				edit: { changes: { "file:///ws/other.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "x" }] } },
			},
			// Unsafe edit targeting .git metadata must be dropped.
			{
				title: "Tamper git config",
				kind: "quickfix",
				edit: { changes: { "file:///ws/.git/config": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "x" }] } },
			},
			// Disallowed URI scheme must be dropped.
			{
				title: "Bad scheme",
				kind: "quickfix",
				edit: { changes: { "https://evil.example/a.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "x" }] } },
			},
			// Resource op mixed with valid TextDocumentEdit must reject the ENTIRE action atomically.
			{
				title: "Delete file + edit",
				kind: "quickfix",
				edit: {
					documentChanges: [
						{ textDocument: { uri: "file:///ws/script.ssl", version: 1 }, edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] },
						{ kind: "delete", uri: "file:///ws/important.ssl" },
					],
				},
			},
			// Partially malformed edit array (valid edit + inverted range) must reject atomically (zero half-applied edits!).
			{
				title: "Half malformed",
				kind: "quickfix",
				edit: {
					changes: {
						"file:///ws/script.ssl": [
							{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" },
							{ range: { start: { line: 0, character: 5 }, end: { line: 0, character: 2 } }, newText: "BAD" },
						],
					},
				},
			},
			// Fractional coordinates must be rejected atomically.
			{
				title: "Fractional range",
				kind: "quickfix",
				edit: {
					changes: {
						"file:///ws/script.ssl": [{ range: { start: { line: 0, character: 0.5 }, end: { line: 0, character: 3 } }, newText: ":IF" }],
					},
				},
			},
			// Both documentChanges AND changes present: must prefer documentChanges only (no double-application!).
			{
				title: "Prefer documentChanges",
				kind: "quickfix",
				edit: {
					documentChanges: [
						{ textDocument: { uri: "file:///ws/script.ssl", version: 1 }, edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] },
					],
					changes: {
						"file:///ws/script.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }],
					},
				},
			},
		];

		const actions = translateLspCodeActions(raw, model, () => false);
		expect(actions.map((a) => a.title)).toEqual(["Uppercase ':if' to ':IF'", "Prefer documentChanges"]);
		expect(actions[0]!.isPreferred).toBe(true);
		expect(actions[0]!.edit!.edits.length).toBe(1);
		expect(actions[1]!.edit!.edits.length).toBe(1); // NOT 2!
		const firstEdit = actions[0]!.edit!.edits[0]! as { textEdit: { range: unknown; text: string } };
		expect(firstEdit.textEdit.range).toEqual(new FakeRange(1, 1, 1, 4));
		expect(actions[0]!.diagnostics?.[0]?.code).toBe("keyword_uppercase");

		// Even if a model's own URI is inside .git or .ssl-studio scratch, translateLspCodeActions returns [].
		const gitModel = fakeModel("file:///ws/.git/config", "x\n");
		const scratchModel = fakeModel("file:///ws/.ssl-studio/scratch-1.ssl", ":if .T.;\n");
		const selfEdit = [{ title: "Self", kind: "quickfix", edit: { changes: { "file:///ws/.git/config": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "y" }] } } }];
		expect(translateLspCodeActions(selfEdit, gitModel, () => false)).toEqual([]);
		const scratchEdit = [{ title: "Self", kind: "quickfix", edit: { changes: { "file:///ws/.ssl-studio/scratch-1.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] } } }];
		expect(translateLspCodeActions(scratchEdit, scratchModel, () => false)).toEqual([]);
	});

	test("[P1-3][P1-4] pickSourceFixAllResult enforces Windows drive normalization, same-doc atomicity, disabled guard, and documentChanges precedence", () => {
		const raw = [
			{ title: "Some quickfix", kind: "quickfix", edit: { changes: { "file:///C:/ws/a.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "X" }] } } },
			// Disabled fixAll must be skipped.
			{ title: "Disabled fixAll", kind: "source.fixAll", disabled: { reason: "off" }, edit: { changes: { "file:///C:/ws/a.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "Y" }] } } },
			{
				title: "Fix all auto-fixable SSL issues (2)",
				kind: "source.fixAll.ssl",
				diagnostics: [{ code: "keyword_uppercase" }, { code: "dot_property_access" }],
				edit: {
					documentChanges: [
						{
							textDocument: { uri: "file:///c:/ws/a.ssl", version: 1 },
							edits: [
								{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" },
								{ range: { start: { line: 1, character: 4 }, end: { line: 1, character: 5 } }, newText: ":" },
							],
						},
					],
					// Duplicate `changes` must NOT double-apply!
					changes: {
						"file:///c:/ws/a.ssl": [
							{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" },
						],
					},
				},
			},
		];
		const picked = pickSourceFixAllResult(raw, "file:///C:/ws/a.ssl");
		expect(picked.fixedCount).toBe(2);
		expect(picked.edits.length).toBe(2);

		// Cross-file edit in source.fixAll must reject the whole fixAll atomically.
		const crossFile = [
			{
				title: "Fix all",
				kind: "source.fixAll",
				edit: {
					changes: {
						"file:///C:/ws/a.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }],
						"file:///etc/hosts": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "!" }],
					},
				},
			},
		];
		expect(pickSourceFixAllResult(crossFile, "file:///C:/ws/a.ssl").edits).toEqual([]);
	});

	test("[REQ-04][P1-4] applyTextEdits rejects inverted and non-integer/NaN ranges without corrupting text while preserving negative clamping", () => {
		const src = "abcdef\nghi\n";
		expect(
			applyTextEdits(src, [
				{ range: { start: { line: 0, character: 5 }, end: { line: 0, character: 2 } }, newText: "X" },
				{ range: { start: { line: 1, character: 0 }, end: { line: 0, character: 0 } }, newText: "Y" },
				{ range: { start: { line: 0, character: 0.5 }, end: { line: 0, character: 3 } }, newText: "Z" },
				{ range: { start: { line: Number.NaN, character: 0 }, end: { line: 0, character: 1 } }, newText: "N" },
				{ range: { start: { line: Number.POSITIVE_INFINITY, character: 0 }, end: { line: 0, character: 1 } }, newText: "I" },
			]),
		).toBe(src);
		// Negative integer positions clamp safely to line 0 / col 0 (preserving r2aLspAndMonaco contract).
		expect(
			applyTextEdits("ab\ncd", [{ range: { start: { line: -2, character: 0 }, end: { line: -1, character: 0 } }, newText: "!" }]),
		).toBe("!ab\ncd");
		// Valid edit in the same batch still applies cleanly while inverted ones are dropped.
		expect(
			applyTextEdits(src, [
				{ range: { start: { line: 0, character: 5 }, end: { line: 0, character: 2 } }, newText: "BAD" },
				{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: "ABC" },
			]),
		).toBe("ABCdef\nghi\n");
		// Meanwhile LSP 3.16 code-action translation rejects negative coordinates strictly (uinteger).
		const negModel = fakeModel("file:///ws/neg.ssl", "ab\n");
		expect(
			translateLspCodeActions(
				[{ title: "Neg", kind: "quickfix", edit: { changes: { "file:///ws/neg.ssl": [{ range: { start: { line: -1, character: 0 }, end: { line: 0, character: 1 } }, newText: "!" }] } } }],
				negModel,
				() => false,
			),
		).toEqual([]);
	});
});

describe("ADR 0059: behavioral LspSession lifecycle, fixAllEdits, scratchFixAll & provider cancellation/clamping", () => {
	test("[P2-1] LspSession.handleDown() (reset / server crash) clears stale capabilities and server info", () => {
		const s = new LspSession();
		s.server = { name: "starlims-lsp", version: LSP_PIN };
		s.capabilities = {
			codeActionProvider: { codeActionKinds: ["quickfix", "source.fixAll"] },
			documentHighlightProvider: true,
			selectionRangeProvider: true,
		};
		expect(s.supportsCodeActions()).toBe(true);
		expect(s.supportsFixAll()).toBe(true);
		expect(s.supportsDocumentHighlight()).toBe(true);
		expect(s.supportsSelectionRange()).toBe(true);

		// Simulate server down (e.g. restarting).
		(s as any).handleDown("restarting");
		expect(s.server).toBeNull();
		expect(s.capabilities).toEqual({});
		expect(s.supportsCodeActions()).toBe(false);
		expect(s.supportsFixAll()).toBe(false);
		expect(s.supportsDocumentHighlight()).toBe(false);
		expect(s.supportsSelectionRange()).toBe(false);
		s.reset();
	});

	test("[P3] LspSession.fixAllEdits handles happy path, disposed model, version drift, and epoch restart", async () => {
		const s = new LspSession();
		(s as any).readyFlag = true;
		(s as any).initialized = Promise.resolve();
		s.capabilities = { codeActionProvider: { codeActionKinds: ["quickfix", "source.fixAll"] } };
		const model = fakeModel("file:///ws/fix.ssl", ":if bOk;\n:ENDIF;\n");

		let resolveReq!: (v: any) => void;
		(s as any).request = async (method: string, params: any) => {
			expect(method).toBe("textDocument/codeAction");
			expect(params.context.only).toEqual(["source.fixAll"]);
			return [
				{
					title: "Fix all",
					kind: "source.fixAll",
					diagnostics: [{ code: "keyword_uppercase" }],
					edit: { changes: { "file:///ws/fix.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] } },
				},
			];
		};

		// Happy path
		const ok = await s.fixAllEdits(model);
		expect(ok.cancelled).toBeUndefined();
		expect(ok.fixedCount).toBe(1);
		expect(ok.edits.length).toBe(1);

		// Version drift mid-flight -> cancelled: true (not empty no-issues!)
		let reqStarted!: () => void;
		let waitReqStarted = new Promise<void>((r) => {
			reqStarted = r;
		});
		(s as any).request = () =>
			new Promise((res) => {
				resolveReq = res;
				reqStarted();
			});
		const driftPromise = s.fixAllEdits(model);
		await waitReqStarted;
		model._bumpVersion();
		resolveReq([
			{
				title: "Fix all",
				kind: "source.fixAll",
				edit: { changes: { "file:///ws/fix.ssl": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] } },
			},
		]);
		const drifted = await driftPromise;
		expect(drifted.cancelled).toBe(true);
		expect(drifted.edits).toEqual([]);

		// Epoch change mid-flight -> cancelled: true
		waitReqStarted = new Promise<void>((r) => {
			reqStarted = r;
		});
		const epochPromise = s.fixAllEdits(model);
		await waitReqStarted;
		(s as any).epoch++;
		resolveReq([]);
		const restarted = await epochPromise;
		expect(restarted.cancelled).toBe(true);

		// Disposed model -> cancelled: true
		model.dispose();
		const disposedRes = await s.fixAllEdits(model);
		expect(disposedRes.cancelled).toBe(true);
		s.reset();
	});

	test("[P3] LspSession.scratchFixAll sends didOpen/didClose cleanly on success, error, and epoch drift", async () => {
		const s = new LspSession();
		(s as any).root = "/ws";
		(s as any).readyFlag = true;
		(s as any).initialized = Promise.resolve();
		const notices: { method: string; uri: string }[] = [];
		(s.client as any).notify = (method: string, params: any) => {
			notices.push({ method, uri: params?.textDocument?.uri ?? "" });
		};

		// 1. Happy path -> didOpen, codeAction, didClose
		s.capabilities = { codeActionProvider: { codeActionKinds: ["quickfix", "source.fixAll"] } };
		(s.client as any).request = async (_method: string, params: any) => [
			{
				title: "Fix all",
				kind: "source.fixAll",
				diagnostics: [{ code: "keyword_uppercase" }],
				edit: { changes: { [params.textDocument.uri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] } },
			},
		];
		const fixed = await s.scratchFixAll(":if bOk;\n", "sample.ssl");
		expect(fixed).toEqual({ text: ":IF bOk;\n", fixedCount: 1 });
		// Told of the text with the fixes in, and asked once more.
		expect(notices.map((n) => n.method)).toEqual(["textDocument/didOpen", "textDocument/didChange", "textDocument/didClose"]);
		expect(new Set(notices.map((n) => n.uri)).size).toBe(1);

		// 2. Request rejection MUST still send didClose in finally!
		notices.length = 0;
		(s.client as any).request = async () => {
			throw new Error("boom");
		};
		await expect(s.scratchFixAll(":if bOk;\n", "sample.ssl")).rejects.toThrow("boom");
		expect(notices.map((n) => n.method)).toEqual(["textDocument/didOpen", "textDocument/didClose"]);

		// 3. Epoch drift mid-flight returns unchanged text and suppresses stale didClose.
		notices.length = 0;
		(s.client as any).request = async (_method: string, params: any) => {
			(s as any).epoch++;
			return [
				{
					title: "Fix all",
					kind: "source.fixAll",
					edit: { changes: { [params.textDocument.uri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }] } },
				},
			];
		};
		const stale = await s.scratchFixAll(":if bOk;\n", "sample.ssl");
		expect(stale).toEqual({ text: ":if bOk;\n", fixedCount: 0 });
		expect(notices.map((n) => n.method)).toEqual(["textDocument/didOpen"]);
		s.reset();
	});

	test("[REQ-04][P1-4][P3] registered providers honor CancellationToken, reject length mismatches, clamp out-of-bounds ranges, and gate on capabilities & RO", async () => {
		registerProviders();
		expect(registeredProviders.codeAction).toBeTruthy();
		expect(registeredProviders.codeAction.metadata?.providedCodeActionKinds).toEqual(["quickfix", "source.fixAll"]);
		expect(registeredProviders.documentHighlight).toBeTruthy();
		expect(registeredProviders.selectionRange).toBeTruthy();

		const model = fakeModel("file:///ws/a.ssl", ":if .T.;\n:ENDIF;\n");
		const origReq = session.request.bind(session);
		const prevRo = session.isPathReadOnly;
		try {
			// Nothing announced -> all 3 short-circuit with zero LSP requests
			let reqCount = 0;
			(session as any).request = async () => {
				reqCount++;
				return null;
			};
			session.capabilities = { hoverProvider: true };
			expect((await registeredProviders.codeAction.provider.provideCodeActions(model, new FakeRange(1, 1, 1, 3), {})).actions).toEqual([]);
			expect(await registeredProviders.documentHighlight.provideDocumentHighlights(model, { lineNumber: 1, column: 1 })).toEqual([]);
			expect(await registeredProviders.selectionRange.provideSelectionRanges(model, [{ lineNumber: 1, column: 1 }])).toEqual([]);
			expect(reqCount).toBe(0);

			// Advertise all 3 capabilities
			session.capabilities = {
				codeActionProvider: { codeActionKinds: ["quickfix", "source.fixAll"] },
				documentHighlightProvider: true,
				selectionRangeProvider: true,
			};

			// Pre-cancelled token short-circuits BEFORE calling session.request
			const cancelledToken = { isCancellationRequested: true };
			expect((await registeredProviders.codeAction.provider.provideCodeActions(model, new FakeRange(1, 1, 1, 3), {}, cancelledToken)).actions).toEqual([]);
			expect(await registeredProviders.documentHighlight.provideDocumentHighlights(model, { lineNumber: 1, column: 1 }, cancelledToken)).toEqual([]);
			expect(await registeredProviders.selectionRange.provideSelectionRanges(model, [{ lineNumber: 1, column: 1 }], cancelledToken)).toEqual([]);
			expect(reqCount).toBe(0);

			// Mid-flight cancellation drops response cleanly
			const midToken = { isCancellationRequested: false };
			(session as any).request = async (method: string) => {
				midToken.isCancellationRequested = true;
				if (method === "textDocument/documentHighlight") {
					return [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, kind: 2 }];
				}
				return [];
			};
			expect(await registeredProviders.documentHighlight.provideDocumentHighlights(model, { lineNumber: 1, column: 1 }, midToken)).toEqual([]);

			// DocumentHighlight drops inverted ranges and clamps out-of-bounds ranges via model.validateRange
			(session as any).request = async () => [
				{ range: { start: { line: 0, character: 5 }, end: { line: 0, character: 2 } }, kind: 2 }, // inverted -> dropped
				{ range: { start: { line: 0, character: 0 }, end: { line: 99, character: 999 } }, kind: 3 }, // clamped
			];
			const hls = await registeredProviders.documentHighlight.provideDocumentHighlights(model, { lineNumber: 1, column: 1 });
			expect(hls.length).toBe(1);
			expect(hls[0].kind).toBe(2); // Write
			expect(hls[0].range.endLineNumber).toBe(model.getLineCount());

			// SelectionRange rejects raw.length !== positions.length (prevents Monaco multi-cursor misalignment)
			(session as any).request = async () => [
				{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } },
			];
			const mismatched = await registeredProviders.selectionRange.provideSelectionRanges(model, [
				{ lineNumber: 1, column: 1 },
				{ lineNumber: 2, column: 1 },
			]);
			expect(mismatched).toEqual([]);

			// SelectionRange clamps out-of-bounds ranges via model.validateRange
			(session as any).request = async () => [
				{ range: { start: { line: 0, character: 0 }, end: { line: 50, character: 200 } } },
			];
			const clampedSr = await registeredProviders.selectionRange.provideSelectionRanges(model, [{ lineNumber: 1, column: 1 }]);
			expect(clampedSr.length).toBe(1);
			expect(clampedSr[0][0].range.endLineNumber).toBe(model.getLineCount());

			// Read-only model never requests code actions even when server advertises them.
			session.isPathReadOnly = () => true;
			let roReqCount = 0;
			(session as any).request = async () => {
				roReqCount++;
				return [];
			};
			const roCa = await registeredProviders.codeAction.provider.provideCodeActions(model, new FakeRange(1, 1, 1, 3), {});
			expect(roCa.actions).toEqual([]);
			expect(roReqCount).toBe(0);
		} finally {
			(session as any).request = origReq;
			session.isPathReadOnly = prevRo;
			session.capabilities = {};
		}
	});
});

describe("the list of fixes ends with all of the file's (B24)", () => {
	/** An answer as the server gives it: the fixes of the place, and all it calls safe in one "source" action. */
	const answer = (uri: string, atPlace: boolean, all: number) => {
		const change = (line: number) => ({ range: { start: { line, character: 0 }, end: { line, character: 3 } }, newText: ":IF" });
		const found = (line: number) => ({ range: change(line).range, severity: 2, code: "keyword_uppercase", message: "Keyword" });
		return [
			...(atPlace
				? [
						{ title: "Change keyword to ':IF'", kind: "quickfix", isPreferred: true, diagnostics: [found(0)], edit: { changes: { [uri]: [change(0)] } } },
						{ title: "Suppress 'keyword_uppercase' on this line", kind: "quickfix", diagnostics: [found(0)], edit: { changes: { [uri]: [change(0)] } } },
					]
				: []),
			...(all ? [{ title: `Fix all auto-fixable SSL issues (${all})`, kind: "source.fixAll", diagnostics: Array.from({ length: all }, (_, i) => found(i)), edit: { changes: { [uri]: Array.from({ length: all }, (_, i) => change(i)) } } }] : []),
		];
	};
	/** The titles in the menu: the editor leaves out of it what is of a "source" kind. */
	const INVOKED = 1;
	const BY_ITSELF = 2;

	test("“Fix all in this file” is its last row when the server has more than one safe fix, and asks the server nothing more", async () => {
		registerProviders();
		const uri = "file:///ws/Level.ssl";
		const model = fakeModel(uri, ":if a;\n:if b;\n:if c;\n");
		const origReq = session.request.bind(session);
		const asked: any[] = [];
		let next: unknown = [];
		(session as any).request = async (_method: string, params: any) => (asked.push(params), next);
		session.capabilities = { codeActionProvider: { codeActionKinds: ["quickfix", "source.fixAll"] } };
		const menu = async (raw: unknown, context: object = { trigger: INVOKED }) => {
			next = raw;
			asked.length = 0;
			const { actions } = await registeredProviders.codeAction.provider.provideCodeActions(model, new FakeRange(1, 1, 1, 1), context);
			expect(asked.length).toBe(1);
			return actions.filter((a: any) => !a.kind.startsWith("source"));
		};
		const titles = async (...args: Parameters<typeof menu>) => (await menu(...args)).map((a: any) => a.title);
		try {
			const rows = await menu(answer(uri, true, 3));
			expect(rows.map((a: any) => a.title)).toEqual(["Change keyword to ':IF'", "Suppress 'keyword_uppercase' on this line", "Fix all in this file (3)"]);
			// It runs the command, and is not what "Auto fix" takes.
			expect(rows.at(-1).command).toEqual({ id: FIX_ALL_IN_FILE, title: "Fix all in this file (3)", arguments: [uri] });
			expect(rows.at(-1).isPreferred).toBeUndefined();
			// One fix is the row above it.
			expect(await titles(answer(uri, true, 1))).toEqual(["Change keyword to ':IF'", "Suppress 'keyword_uppercase' on this line"]);
			expect(await titles(answer(uri, false, 0))).toEqual([]);
			// Asked for with the key, it is there on any line. The light bulb does not come for it alone.
			expect(await titles(answer(uri, false, 2))).toEqual(["Fix all in this file (2)"]);
			expect(await titles(answer(uri, false, 2), { trigger: BY_ITSELF })).toEqual([]);
			expect(await titles(answer(uri, true, 2), { trigger: BY_ITSELF })).toContain("Fix all in this file (2)");
			// The editor's own "Fix all" asks for that kind alone.
			expect(await titles(answer(uri, false, 2), { trigger: INVOKED, only: "source.fixAll" })).toEqual([]);
		} finally {
			(session as any).request = origReq;
			session.capabilities = {};
		}
	});
});

describe("ADR 0059: ReviewView Quick Fix behavioral mount, check refresh, Command Palette & 27-theme WCAG AA contrast", () => {
	test("[P1-1] refreshSslProposalChecks matches real Agent/Plan check shapes, warning tolerance, cleared notes, and timeout fallback", () => {
		// Real Agent check shape ("No SSL errors"): fixing errors with 1 warning left passes ok:true!
		const agentBase = [{ label: "No SSL errors", ok: false, detail: "2 errors — Line 1: bad" }];
		const warnOnly = refreshSslProposalChecks(
			agentBase,
			{ timedOut: false, diagnostics: [{ severity: 2, line: 4, code: "equals_vs_strict_equals", message: "Use ==" }] },
			true,
		);
		expect(warnOnly.checks[0]).toEqual({ label: "No SSL errors", ok: true, detail: "1 warning" });
		expect(warnOnly.hasNote).toBe(true);
		expect(warnOnly.note).toContain("Use ==");

		// Clearing ALL findings returns hasNote:true and note:undefined so caller does NOT resurrect stale reviewNote!
		const clean = refreshSslProposalChecks(agentBase, { timedOut: false, diagnostics: [] }, true);
		expect(clean.checks[0]).toEqual({ label: "No SSL errors", ok: true, detail: "0 errors, 0 warnings" });
		expect(clean.hasNote).toBe(true);
		expect(clean.note).toBeUndefined();
		const staleReviewNote = "- Line 1: old error";
		const handoffNote = clean ? clean.note : staleReviewNote;
		expect(handoffNote).toBeUndefined();

		// Timeout transitions to ok:null ("SSL language server check"), never a green pass!
		const timedOut = refreshSslProposalChecks(agentBase, { timedOut: true, diagnostics: [] }, true);
		expect(timedOut.checks[0]!.label).toBe("SSL language server check");
		expect(timedOut.checks[0]!.ok).toBeNull();

		// Real Plan build/test check shape ("No errors") preserves non-LSP checks and leaves second-opinion note untouched (updateNote: false).
		const planBase = [
			{ label: "Every call resolves", ok: true },
			{ label: "No errors", ok: false, detail: "2 errors" },
		];
		const planRefreshed = refreshSslProposalChecks(planBase, { timedOut: false, diagnostics: [] }, false);
		expect(planRefreshed.checks).toEqual([
			{ label: "Every call resolves", ok: true },
			{ label: "No errors", ok: true, detail: "nothing found" },
		]);
		expect(planRefreshed.hasNote).toBe(false);

		// canShowQuickFix suppresses compare, read-only, non-SSL, zero fixes, Tidy Step 5 (disableQuickFix), and blocked proposals.
		expect(canShowQuickFix({ language: "ssl" }, false, 2)).toBe(true);
		expect(canShowQuickFix({ language: "ssl" }, false, 0)).toBe(false);
		expect(canShowQuickFix({ language: "ssl" }, true, 2)).toBe(false);
		expect(canShowQuickFix({ language: "ssl", disableQuickFix: true }, false, 2)).toBe(false);
		expect(canShowQuickFix({ language: "ssl", blocked: "Failed patch" }, false, 2)).toBe(false);
		expect(canShowQuickFix({ language: "ssl", compare: { left: "A", right: "B" } }, false, 2)).toBe(false);
		expect(canShowQuickFix({ language: "markdown" }, false, 2)).toBe(false);

		// When Quick Fix refreshes real "No SSL errors" check to ok:true, Fix with Agent hides automatically.
		const reviewObj = {
			onFixWithAgent: () => {},
			checks: [{ label: "No SSL errors", ok: false, detail: "1 error" }],
		};
		expect(canShowFixWithAgent(reviewObj, false)).toBe(true);
		expect(canShowFixWithAgent(reviewObj, false, clean.checks)).toBe(false);
	});

	test("[REQ-11][P1-1][P1-2][P2-2] mounted ReviewView applies Quick Fix on CRLF files, refreshes checks/notes, guards same-tick accept/reject, clears stale button on edit, and restores on Ctrl+Z", async () => {
		const origScratchFixAll = session.scratchFixAll.bind(session);
		const origSupportsFixAll = session.supportsFixAll.bind(session);
		const prevLspState = snapshot(state).lsp.state;
		const prevWs = snapshot(state).workspace;

		let acceptCalls = 0;
		let rejectCalls = 0;
		const fixWithAgentCalls: { text: string; live?: { checks?: any[]; note: string | undefined } }[] = [];
		const scratchSeenTexts: string[] = [];
		let resolveRefresh!: (v: any) => void;
		let refreshSeenText = "";

		(session as any).supportsFixAll = () => true;
		(session as any).scratchFixAll = async (text: string) => {
			scratchSeenTexts.push(text);
			if (text.includes(":if bOk;")) {
				return { text: text.replace(":if bOk;", ":IF bOk;"), fixedCount: 1 };
			}
			return { text, fixedCount: 0 };
		};
		setState((s) => {
			s.lsp = { state: "running" };
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", readOnly: false }] } as any;
		});

		const initialChecks = [{ label: "No SSL errors", ok: false, detail: "1 error — Line 1: Uppercase :IF" }];
		const initialNote = "- Line 1: keyword_uppercase: Use :IF";
		const originalCrlf = ":PROCEDURE Demo;\r\n:ENDPROC;\r\n";
		const proposedLf = ":if bOk;\n:ENDIF;\n";

		(globalThis as any).__sslCaptureJsx = true;
		let dispose: (() => void) | null = null;
		try {
			await openReview({
				title: "Agent proposal: sample.ssl",
				path: "/ws/sample.ssl",
				original: originalCrlf,
				proposed: proposedLf,
				language: "ssl",
				checks: initialChecks,
				note: initialNote,
				onRefreshChecks: (nextText: string) => {
					refreshSeenText = nextText;
					return new Promise((res) => {
						resolveRefresh = res;
					});
				},
				onFixWithAgent: (text, live) => {
					fixWithAgentCalls.push({ text, live });
				},
				onAccept: () => {
					acceptCalls++;
				},
				onReject: () => {
					rejectCalls++;
				},
			});
			flush();

			let tree: any;
			dispose = createRoot((d) => {
				tree = ReviewView();
				return d;
			});
			flush();

			// Verify CRLF EOL normalization happened in onSettled and liveProposed synced BEFORE debounce!
			expect(lastDiffModels).toBeTruthy();
			expect(lastDiffModels!.modified.getEOL()).toBe("\r\n");
			expect(lastDiffModels!.modified.getValue()).toBe(":if bOk;\r\n:ENDIF;\r\n");

			// Wait past the 120ms debounce so scratchFixAll runs on the CRLF text.
			await Bun.sleep(160);
			flush();
			expect(scratchSeenTexts.at(-1)).toBe(":if bOk;\r\n:ENDIF;\r\n");

			const buttons = findJsx(tree, (n) => n.type === "button");
			const quickFixBtn = buttons.find((b) => b.props?.class === "review-quickfix-btn");
			const fixAgentBtn = buttons.find((b) => b.props?.class === "review-fix-btn");
			const acceptBtn = buttons.find((b) => b.props?.class === "primary");
			const rejectBtn = buttons.find((b) => b.props?.children === "Reject");
			expect(quickFixBtn).toBeTruthy();
			expect(fixAgentBtn).toBeTruthy();
			expect(acceptBtn).toBeTruthy();
			expect(rejectBtn).toBeTruthy();

			// 1. Trigger Quick Fix while onRefreshChecks stays pending — CRLF edit applies cleanly!
			quickFixBtn.props.onClick();
			expect(lastDiffModels!.modified.getValue()).toBe(":IF bOk;\r\n:ENDIF;\r\n");
			expect(refreshSeenText).toBe(":IF bOk;\r\n:ENDIF;\r\n");

			// 2. Same-tick Accept & Reject during pending Quick Fix refresh MUST be blocked by synchronous isQuickFixing!
			acceptBtn.props.onClick();
			rejectBtn.props.onClick();
			await Promise.resolve();
			expect(acceptCalls).toBe(0);
			expect(rejectCalls).toBe(0);

			// 3. Complete async onRefreshChecks with green checks and cleared note (undefined).
			resolveRefresh({
				checks: [{ label: "No SSL errors", ok: true, detail: "0 errors, 0 warnings" }],
				hasNote: true,
				note: undefined,
			});
			await Promise.resolve();
			await Promise.resolve();
			flush();

			// Clicking Fix with Agent handler observes the refreshed green checks and undefined note (never stale initialNote!).
			fixAgentBtn.props.onClick();
			expect(fixWithAgentCalls.at(-1)).toEqual({
				text: ":IF bOk;\r\n:ENDIF;\r\n",
				live: { checks: [{ label: "No SSL errors", ok: true, detail: "0 errors, 0 warnings" }], note: undefined },
			});

			// 4. Ctrl+Z undo back to untouched restores initial checks & note immediately!
			lastDiffModels!.modified._undo();
			flush();
			expect(lastDiffModels!.modified.getValue()).toBe(":if bOk;\r\n:ENDIF;\r\n");
			fixAgentBtn.props.onClick();
			expect(fixWithAgentCalls.at(-1)).toEqual({
				text: ":if bOk;\r\n:ENDIF;\r\n",
				live: { checks: initialChecks, note: initialNote },
			});

			// 5. After debounce repopulates quickFixState, typing an edit synchronously clears quickFixState BEFORE 120ms debounce!
			await Bun.sleep(160);
			flush();
			lastDiffModels!.modified.setValue(":if bOk;\r\n/* edited ;\r\n:ENDIF;\r\n");
			flush();
			const editedSnapshot = lastDiffModels!.modified.getValue();
			// Clicking stale Quick Fix immediately during the 120ms debounce window must be a complete no-op!
			quickFixBtn.props.onClick();
			expect(lastDiffModels!.modified.getValue()).toBe(editedSnapshot);
		} finally {
			(globalThis as any).__sslCaptureJsx = false;
			dispose?.();
			closeReview();
			(session as any).scratchFixAll = origScratchFixAll;
			(session as any).supportsFixAll = origSupportsFixAll;
			setState((s) => {
				s.lsp = { state: prevLspState } as any;
				s.workspace = prevWs as any;
			});
		}
	});

	test("[P2-1][P3] fixAllActiveSslDocument awaits fixAllEdits without premature supportsFixAll check, applies 1 edit, and handles RO / cancelled cleanly", async () => {
		expect(commands.some((c) => c.id === "ssl-fix-all" && c.label === "SSL: Fix All Auto-Fixable Issues")).toBe(true);

		const origFixAllEdits = session.fixAllEdits.bind(session);
		const origSupportsFixAll = session.supportsFixAll.bind(session);
		const { scratchFixAll, analyze } = session;
		const prevLsp = snapshot(state).lsp;
		const prevWs = snapshot(state).workspace;
		const prevGroups = JSON.parse(JSON.stringify(snapshot(state).groups));
		const prevActiveGroup = snapshot(state).activeGroup;

		const scriptPath = canonical("/ws/demo.ssl");
		const roPath = canonical("/ro/locked.ssl");
		const mdPath = canonical("/ws/notes.md");
		const sslModel = createFakeModel(":if bOk;\n:ENDIF;\n", "ssl", FakeUri.file(scriptPath));
		const roModel = createFakeModel(":if bOk;\n:ENDIF;\n", "ssl", FakeUri.file(roPath));
		const mdModel = createFakeModel("# Hello\n", "markdown", FakeUri.file(mdPath));

		const lastNotice = () => snapshot(state).messages.at(-1)?.text ?? "";

		try {
			documents.set(scriptPath, { path: scriptPath, model: sslModel, savedText: sslModel.getValue(), dirty: false } as any);
			documents.set(roPath, { path: roPath, model: roModel, savedText: roModel.getValue(), dirty: false } as any);
			documents.set(mdPath, { path: mdPath, model: mdModel, savedText: mdModel.getValue(), dirty: false } as any);
			setState((s) => {
				s.workspace = {
					root: "/ws",
					name: "ws",
					folders: [
						{ path: "/ws", name: "ws", readOnly: false },
						{ path: "/ro", name: "ro", readOnly: true },
					],
				} as any;
				s.activeGroup = 0;
				s.groups = [{ tabs: [scriptPath, roPath, mdPath], active: scriptPath }];
				s.lsp = { state: "running" };
				s.messages = [];
			});
			flush();

			// 1. Even when session.supportsFixAll() is synchronously false (init still completing), fixAllActiveSslDocument
			// MUST await session.fixAllEdits(model) and apply the returned edits!
			let awaitedFixAll = false;
			(session as any).supportsFixAll = () => false;
			(session as any).fixAllEdits = async () => {
				awaitedFixAll = true;
				return {
					fixedCount: 1,
					edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ":IF" }],
				};
			};
			// What the first fixes brought out is mended with them, and the notice says what is left.
			(session as any).scratchFixAll = async (text: string) => ({ text: text.replace(":ENDIF;", ":ENDIF; /* 2;"), fixedCount: 1 });
			(session as any).analyze = async (text: string) => ({ diagnostics: text.includes("/* 2;") ? [{}, {}, {}] : [], symbols: [], timedOut: false });
			await fixAllActiveSslDocument();
			flush();
			expect(awaitedFixAll).toBe(true);
			expect(sslModel.getValue()).toBe(":IF bOk;\n:ENDIF; /* 2;\n");
			expect(lastNotice()).toBe("Fixed 2 auto-fixable SSL issues in demo.ssl. 3 problems are left to fix by hand.");

			// Nothing to mend by itself is not the same as nothing wrong. An answer that did not come is not counted.
			(session as any).fixAllEdits = async () => ({ edits: [], fixedCount: 0 });
			await fixAllActiveSslDocument();
			flush();
			expect(lastNotice()).toBe("No auto-fixable SSL issues found in demo.ssl. 3 problems are left to fix by hand.");
			(session as any).analyze = async () => ({ diagnostics: [], symbols: [], timedOut: true });
			await fixAllActiveSslDocument();
			flush();
			expect(lastNotice()).toBe("No auto-fixable SSL issues found in demo.ssl.");

			// The last row of the list of fixes runs the same command, on the file in front and on no other.
			installKeys();
			let fixes = 0;
			(session as any).fixAllEdits = async () => (fixes++, { edits: [], fixedCount: 0, cancelled: true });
			registeredCommands[FIX_ALL_IN_FILE]!(null, sslModel.uri.toString());
			await Promise.resolve();
			expect(fixes).toBe(1);
			registeredCommands[FIX_ALL_IN_FILE]!(null, "file:///ws/Other.ssl");
			flush();
			expect(fixes).toBe(1);
			expect(lastNotice()).toBe("Open the file itself to fix all of it.");

			// 2. Cancelled mid-flight (edit or restart) exits silently with ZERO false "No auto-fixable SSL issues found" notice!
			const beforeCount = snapshot(state).messages.length;
			(session as any).fixAllEdits = async () => ({ edits: [], fixedCount: 0, cancelled: true });
			await fixAllActiveSslDocument();
			flush();
			expect(snapshot(state).messages.length).toBe(beforeCount);

			// 3. Read-only folder is refused before calling LSP.
			let roCalled = false;
			(session as any).fixAllEdits = async () => {
				roCalled = true;
				return { edits: [], fixedCount: 0 };
			};
			setState((s) => {
				s.groups[0]!.active = roPath;
			});
			flush();
			await fixAllActiveSslDocument();
			flush();
			expect(roCalled).toBe(false);
			expect(lastNotice()).toContain("read-only workspace folder");

			// 5. Non-SSL file is refused cleanly.
			setState((s) => {
				s.groups[0]!.active = mdPath;
			});
			flush();
			await fixAllActiveSslDocument();
			flush();
			expect(lastNotice()).toContain("applies only to SSL files");

			// 6. Stopped LSP is refused cleanly.
			setState((s) => {
				s.groups[0]!.active = scriptPath;
				s.lsp = { state: "stopped" };
			});
			flush();
			await fixAllActiveSslDocument();
			flush();
			expect(lastNotice()).toContain("language server is not running");
		} finally {
			(session as any).fixAllEdits = origFixAllEdits;
			(session as any).supportsFixAll = origSupportsFixAll;
			Object.assign(session, { scratchFixAll, analyze });
			documents.delete(scriptPath);
			documents.delete(roPath);
			documents.delete(mdPath);
			sslModel.dispose();
			roModel.dispose();
			mdModel.dispose();
			setState((s) => {
				s.lsp = prevLsp as any;
				s.workspace = prevWs as any;
				s.groups = prevGroups;
				s.activeGroup = prevActiveGroup;
				s.messages = [];
			});
		}
	});

	test(".review-quickfix-btn maintains >= 4.5:1 WCAG AA text contrast across all 27 built-in themes", () => {
		const classicVars = (raw: { colors: Record<string, string> }) => ({
			"--strong-fg": raw.colors["tab.activeForeground"] ?? raw.colors["editor.foreground"]!,
			"--panel-bg": raw.colors["panel.background"]!,
			"--accent": raw.colors["focusBorder"]!,
		});
		const all27 = [
			{ name: "studio-dark", vars: classicVars(darkTheme as { colors: Record<string, string> }) },
			{ name: "studio-light", vars: classicVars(lightTheme as { colors: Record<string, string> }) },
			...allOklchThemes().map((entry) => ({ name: entry.id, vars: studioVars(entry.studio) })),
		];
		expect(all27.length).toBe(27);

		for (const t of all27) {
			const fg = t.vars["--strong-fg"]!;
			const panelBg = t.vars["--panel-bg"]!;
			const accent = t.vars["--accent"]!;
			expect(contrast(fg, mixHex(accent, 12, panelBg))).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(fg, mixHex(accent, 20, panelBg))).toBeGreaterThanOrEqual(TEXT);
		}
	});
});

// Live JSON-RPC stdio round-trip against the pinned server (vendor/ or STARLIMS_LSP). It asked a build in the sibling
// checkout, which is whatever was last built there.
const pinnedLsp = pinnedServer();

describe(`ADR 0059: live JSON-RPC integration with starlims-lsp ${LSP_PIN}`, () => {
	let proc: ReturnType<typeof Bun.spawn> | null = null;
	let nextId = 1;
	const pending = new Map<number, (msg: any) => void>();
	const publishedDiags = new Map<string, any[]>();
	const diagWaiters = new Map<string, (diags: any[]) => void>();

	const sendMsg = (msg: object) => {
		const stdin = proc?.stdin as { write: (d: Uint8Array) => void; flush?: () => void } | undefined;
		if (!stdin) throw new Error("LSP stdin unavailable");
		stdin.write(Buffer.from(frame(JSON.stringify(msg)), "utf8"));
		stdin.flush?.();
	};

	const rpc = (method: string, params: unknown): Promise<any> =>
		new Promise((resolveReq, rejectReq) => {
			const id = nextId++;
			const timer = setTimeout(() => {
				pending.delete(id);
				rejectReq(new Error(`LSP request ${method} timed out`));
			}, 8000);
			pending.set(id, (msg) => {
				clearTimeout(timer);
				if (msg.error) rejectReq(new Error(msg.error.message ?? JSON.stringify(msg.error)));
				else resolveReq(msg.result);
			});
			sendMsg({ jsonrpc: "2.0", id, method, params });
		});

	const waitDiags = (uri: string): Promise<any[]> =>
		new Promise((resolveWait, rejectWait) => {
			const timer = setTimeout(() => {
				diagWaiters.delete(uri);
				rejectWait(new Error(`Diagnostics timed out for ${uri}`));
			}, 8000);
			diagWaiters.set(uri, (diags) => {
				clearTimeout(timer);
				resolveWait(diags);
			});
		});

	// Stopped with nothing written to it: a `shutdown` still on its way when the process ends is an EPIPE that no
	// `try` here sees, and on Windows it failed the run between two test files.
	afterAll(async () => {
		proc?.kill();
		await proc?.exited;
		proc = null;
	});

	test.skipIf(!pinnedLsp)("end-to-end initialize, codeAction/source.fixAll, documentHighlight, and selectionRange over stdio", async () => {
		proc = Bun.spawn([pinnedLsp!, "--stdio"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
		const reader = createFrameReader((body) => {
			const msg = JSON.parse(body);
			if (typeof msg.id === "number" && pending.has(msg.id)) {
				const fn = pending.get(msg.id)!;
				pending.delete(msg.id);
				fn(msg);
			} else if (msg.method === "textDocument/publishDiagnostics") {
				const uri = msg.params?.uri as string;
				const diags = (msg.params?.diagnostics ?? []) as any[];
				publishedDiags.set(uri, diags);
				const waiter = diagWaiters.get(uri);
				if (waiter) {
					diagWaiters.delete(uri);
					waiter(diags);
				}
			}
		});
		void (async () => {
			const stream = proc!.stdout as ReadableStream<Uint8Array>;
			for await (const chunk of stream) reader(chunk);
		})();

		const init = await rpc("initialize", {
			processId: null,
			rootUri: "file:///tmp/phase-b-test",
			initializationOptions: { ssl: { diagnostics: { infoDiagnostics: true } } },
			capabilities: {
				textDocument: {
					codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix", "source.fixAll"] } }, isPreferredSupport: true },
					documentHighlight: {},
					selectionRange: {},
				},
			},
		});
		sendMsg({ jsonrpc: "2.0", method: "initialized", params: {} });

		expect(hasCodeActionCapability(init.capabilities)).toBe(true);
		expect(hasFixAllCapability(init.capabilities)).toBe(true);
		expect(hasDocumentHighlightCapability(init.capabilities)).toBe(true);
		expect(hasSelectionRangeCapability(init.capabilities)).toBe(true);

		const uri = "file:///tmp/phase-b-test/sample.ssl";
		const broken = [
			":PROCEDURE CheckOrder;",
			":DECLARE bOk, sCode, oObj, sProp;",
			"bOk := .T.;",
			"sCode := \"AB\";",
			":if bOk AND sCode <> \"ZZ\";",
			"    oObj := Email();",
			"    sProp := oObj.Subject;",
			"    bOk := sCode = \"A\";",
			":ENDIF;",
			":RETURN bOk;",
			":ENDPROC;",
			"",
		].join("\n");

		const firstDiagsPromise = waitDiags(uri);
		sendMsg({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "ssl", version: 1, text: broken } } });
		const beforeDiags = await firstDiagsPromise;
		const beforeCodes = new Set(beforeDiags.map((d: any) => d.code));
		expect(beforeCodes.has("keyword_uppercase")).toBe(true);
		expect(beforeCodes.has("bare_logical_operator")).toBe(true);
		expect(beforeCodes.has("class_instantiation_curly")).toBe(true);
		expect(beforeCodes.has("dot_property_access")).toBe(true);

		// 1. source.fixAll fixes safe mechanical issues while preserving explicit-intent `=`.
		const fixAllRaw = await rpc("textDocument/codeAction", {
			textDocument: { uri },
			range: { start: { line: 0, character: 0 }, end: { line: 11, character: 0 } },
			context: { diagnostics: [], only: ["source.fixAll"] },
		});
		const picked = pickSourceFixAllResult(fixAllRaw, uri);
		// The list of fixes for one place has them all as well: "Fix all in this file" is made of that answer.
		const atPlace = await rpc("textDocument/codeAction", { textDocument: { uri }, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, context: { diagnostics: [] } });
		expect(pickSourceFixAllResult(atPlace, uri).fixedCount).toBe(picked.fixedCount);
		expect(picked.edits.length).toBeGreaterThanOrEqual(4);
		const repaired = applyTextEdits(broken, picked.edits);
		expect(repaired).toContain(":IF bOk .AND. sCode != \"ZZ\";");
		expect(repaired).toContain("oObj := Email{};");
		expect(repaired).toContain("sProp := oObj:Subject;");
		// Explicit-intent `=` stays untouched by source.fixAll.
		expect(repaired).toContain("bOk := sCode = \"A\";");

		const afterDiagsPromise = waitDiags(uri);
		sendMsg({ jsonrpc: "2.0", method: "textDocument/didChange", params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: repaired }] } });
		const afterDiags = await afterDiagsPromise;
		const afterCodes = new Set(afterDiags.map((d: any) => d.code));
		expect(afterCodes.has("keyword_uppercase")).toBe(false);
		expect(afterCodes.has("bare_logical_operator")).toBe(false);
		expect(afterCodes.has("class_instantiation_curly")).toBe(false);
		expect(afterCodes.has("dot_property_access")).toBe(false);

		// 2. Document highlight returns Read/Write kinds translated cleanly to Monaco enum (Write=2, Read=1).
		const hlRaw = await rpc("textDocument/documentHighlight", {
			textDocument: { uri },
			position: { line: 2, character: 1 }, // `bOk := .T.;`
		});
		expect(Array.isArray(hlRaw)).toBe(true);
		expect(hlRaw.length).toBe(5);
		const kinds = hlRaw.map((h: any) => toMonacoHighlightKind(h.kind));
		expect(kinds).toContain(2); // Write
		expect(kinds).toContain(1); // Read

		// 3. Selection range flattens nested AST chain from inner string -> quoted string -> statement -> block -> proc -> doc.
		const srRaw = await rpc("textDocument/selectionRange", {
			textDocument: { uri },
			positions: [{ line: 3, character: 10 }], // inside `"AB"`
		});
		expect(Array.isArray(srRaw)).toBe(true);
		expect(srRaw.length).toBe(1);
		const flat = flattenLspSelectionRange(srRaw[0]);
		expect(flat.length).toBeGreaterThanOrEqual(4);
		expect(flat[0]!.range).toEqual(new FakeRange(4, 11, 4, 13)); // inner `AB`
		expect(flat[1]!.range).toEqual(new FakeRange(4, 10, 4, 14)); // `"AB"`
	});
});
