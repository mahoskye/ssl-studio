import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { flush } from "solid-js";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as oniguruma from "vscode-oniguruma";
import { Registry } from "vscode-textmate";
import { LspProcess } from "../src/bun/lsp";
import { LEGEND, semanticRules, tokenStyle, translateTokens } from "../src/view/editor/semantic";
import { LspClient } from "../src/view/lsp/client";
import { applyTextEdits, changedRanges } from "../src/view/lsp/edits";
import { LSP_PIN } from "../src/bun/tools";
import { formatter, pinnedServer } from "./pinnedFormatter";

// Minimal browser & Monaco shims so editor/LSP view modules load cleanly under Bun tests.
if (typeof (globalThis as any).window === "undefined") {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		addEventListener() {},
		removeEventListener() {},
		location: { href: "http://localhost/" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: {} },
		createElement: () => ({ style: {} }),
	};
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
		if (raw.startsWith("file://")) {
			const decoded = decodeURI(raw.slice("file://".length));
			return new MockUri("file", decoded);
		}
		const idx = raw.indexOf(":");
		return idx >= 0 ? new MockUri(raw.slice(0, idx), raw.slice(idx + 1)) : new MockUri("file", raw);
	}
	static from(parts: { scheme: string; path?: string }) {
		return new MockUri(parts.scheme, parts.path ?? "/");
	}
}

const mockModels = new Map<string, any>();
const mockMarkers = new Map<string, Map<string, any[]>>();

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: MockRange,
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: MockUri,
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	languages: noopProxy({
		CompletionItemKind: { Text: 0, Method: 1, Function: 2, Constructor: 3, Field: 4, Variable: 5, Class: 6, Interface: 7, Module: 8, Property: 9, Unit: 10, Value: 11, Enum: 12, Keyword: 13, Snippet: 14, Color: 15, File: 16, Reference: 17, Folder: 18, EnumMember: 19, Constant: 20, Struct: 21, Event: 22, Operator: 23, TypeParameter: 24 },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
		FoldingRangeKind: { Comment: { value: "comment" }, Imports: { value: "imports" }, Region: { value: "region" } },
		SymbolKind: { Namespace: 2, Class: 4, Method: 5, Function: 11 },
	}),
	editor: noopProxy({
		getEditors: () => [],
		ScrollType: { Immediate: 1 },
		getModels: () => [...mockModels.values()],
		getModel: (uri: MockUri) => mockModels.get(uri.toString()) ?? null,
		setModelMarkers: (model: any, owner: string, markers: any[]) => {
			const key = model.uri.toString();
			let byOwner = mockMarkers.get(key);
			if (!byOwner) {
				byOwner = new Map();
				mockMarkers.set(key, byOwner);
			}
			byOwner.set(owner, markers);
		},
		getModelMarkers: (filter?: { resource?: MockUri }) => {
			if (filter?.resource) {
				const byOwner = mockMarkers.get(filter.resource.toString());
				return byOwner ? [...byOwner.values()].flat() : [];
			}
			return [...mockMarkers.values()].flatMap((m) => [...m.values()].flat());
		},
	}),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));

const { matchMarkerSeverity, observeMarkerHoverSeverity } = await import("../src/view/editor/hoverSeverity");
const { normalizeMonacoHex, sslCommentSpans } = await import("../src/view/editor/textmate");
const { inComments } = await import("../src/view/renames");
const { diagnostics, publishFindings, toMinimalEdits, LspSession } = await import("../src/view/lsp/session");

const rootTmp = mkdtempSync(join(tmpdir(), "ssl-studio-r2a-"));
afterAll(() => rmSync(rootTmp, { recursive: true, force: true }));

function makeFakeModel(text: string, uriStr = "file:///ws/test.ssl", eol = "\n") {
	const uri = MockUri.parse(uriStr);
	let value = text;
	let disposed = false;
	const lines = () => value.split(eol);
	const model: any = {
		uri,
		getLanguageId: () => "ssl",
		getAlternativeVersionId: () => 1,
		isDisposed: () => disposed,
		dispose: () => {
			disposed = true;
			mockModels.delete(uri.toString());
		},
		getEOL: () => eol,
		getValue: () => value,
		getLineCount: () => lines().length,
		getFullModelRange: () => {
			const ls = lines();
			return new MockRange(1, 1, ls.length, (ls[ls.length - 1]?.length ?? 0) + 1);
		},
		getLinesContent: () => lines(),
		getValueLength: () => value.length,
		getLineMaxColumn: (lineNumber: number) => (lines()[lineNumber - 1]?.length ?? 0) + 1,
		validateRange: (r: MockRange) => {
			const ls = lines();
			const clampPos = (line: number, col: number) => {
				if (line < 1) return { line: 1, col: 1 };
				if (line > ls.length) return { line: ls.length, col: ls[ls.length - 1]!.length + 1 };
				return { line, col: Math.min(Math.max(1, col), ls[line - 1]!.length + 1) };
			};
			const start = clampPos(r.startLineNumber, r.startColumn);
			const end = clampPos(r.endLineNumber, r.endColumn);
			return new MockRange(start.line, start.col, end.line, end.col);
		},
		getValueInRange: (r: MockRange) => {
			const ls = lines();
			if (r.startLineNumber === r.endLineNumber) {
				return ls[r.startLineNumber - 1]!.slice(r.startColumn - 1, r.endColumn - 1);
			}
			const parts = [ls[r.startLineNumber - 1]!.slice(r.startColumn - 1)];
			for (let l = r.startLineNumber + 1; l < r.endLineNumber; l++) parts.push(ls[l - 1]!);
			parts.push(ls[r.endLineNumber - 1]!.slice(0, r.endColumn - 1));
			return parts.join(eol);
		},
		onDidChangeContent: () => ({ dispose() {} }),
		onWillDispose: () => ({ dispose() {} }),
		getVersionId: () => 1,
		applyEdits(edits: { range: MockRange; text: string }[]) {
			const offsetOf = (line: number, col: number) => {
				const ls = lines();
				let off = 0;
				for (let i = 0; i < line - 1; i++) off += ls[i]!.length + eol.length;
				return off + (col - 1);
			};
			const placed = edits
				.map((e) => ({
					from: offsetOf(e.range.startLineNumber, e.range.startColumn),
					to: offsetOf(e.range.endLineNumber, e.range.endColumn),
					text: e.text,
				}))
				.sort((a, b) => b.from - a.from || b.to - a.to);
			for (const e of placed) value = value.slice(0, e.from) + e.text + value.slice(e.to);
			return value;
		},
	};
	mockModels.set(uri.toString(), model);
	return model;
}

describe("edits.ts LSP Position clamping and changedRanges", () => {
	const at = (line: number, character: number) => ({ line, character });

	test("applyTextEdits clamps columns past EOL before LF and CRLF without splitting CRLF", () => {
		expect(applyTextEdits("ab\ncd", [{ range: { start: at(0, 99), end: at(0, 99) }, newText: "!" }])).toBe("ab!\ncd");
		expect(applyTextEdits("ab\r\ncd", [{ range: { start: at(0, 99), end: at(0, 99) }, newText: "!" }])).toBe("ab!\r\ncd");
		expect(applyTextEdits("\r\ncd", [{ range: { start: at(0, 5), end: at(0, 5) }, newText: "!" }])).toBe("!\r\ncd");
		// Full-line CRLF deletion spans into next line column 0 and removes CRLF cleanly.
		expect(applyTextEdits("ab\r\ncd", [{ range: { start: at(0, 0), end: at(1, 0) }, newText: "" }])).toBe("cd");
		// Replacing to past EOL on line 0 does not swallow the newline.
		expect(applyTextEdits("ab\r\ncd", [{ range: { start: at(0, 1), end: at(0, 99) }, newText: "X" }])).toBe("aX\r\ncd");
	});

	test("applyTextEdits clamps negative line and negative character safely", () => {
		expect(applyTextEdits("ab\ncd", [{ range: { start: at(-2, 0), end: at(-1, 0) }, newText: "!" }])).toBe("!ab\ncd");
		expect(applyTextEdits("ab\ncd", [{ range: { start: at(-5, -3), end: at(0, 1) }, newText: "Z" }])).toBe("Zb\ncd");
	});

	test("changedRanges preserves non-empty adjacent ranges on leading and interior pure deletions", () => {
		// Pure deletion before first kept line in trimmed middle:
		const r1 = changedRanges(["a", "d1", "k", "d2", "b"], ["a", "k", "b"]);
		expect(r1.length).toBeGreaterThanOrEqual(1);
		expect(r1.some(([s, e]) => s <= 1 && e >= 0)).toBe(true);
		for (const [s, e] of r1) {
			expect(s).toBeGreaterThanOrEqual(0);
			expect(e).toBeGreaterThanOrEqual(s);
			expect(e).toBeLessThan(3);
		}

		// Leading deletion at start of file + edit later in file:
		const r2 = changedRanges(["deleted", "k1", "k2", "k3", "old"], ["k1", "k2", "k3", "new"]);
		expect(r2).toEqual([
			[0, 0],
			[3, 3],
		]);

		// Deletion right after a kept prefix and before a kept middle, with a separate edit later:
		const r3 = changedRanges(["a", "deleted", "k1", "k2", "old"], ["a", "k1", "k2", "new"]);
		expect(r3).toEqual([
			[0, 0],
			[3, 3],
		]);
	});
});

describe("semantic.ts independent inheritance, empty rules, language qualifiers, and >=32 modifiers", () => {
	test("inherits foreground when a more specific rule sets only fontStyle", () => {
		// TextMate tokenColors inheritance:
		const scopeTheme = {
			semanticHighlighting: true,
			tokenColors: [
				{ scope: "variable", settings: { foreground: "#444444" } },
				{ scope: "variable.parameter", settings: { fontStyle: "italic" } },
			],
		};
		expect(tokenStyle(scopeTheme, "parameter", [])).toEqual({ foreground: "#444444", fontStyle: "italic" });

		// semanticTokenColors inheritance from less-specific semantic rule:
		const semTheme = {
			semanticHighlighting: true,
			semanticTokenColors: {
				variable: "#aaaaaa",
				"variable.readonly": { italic: true },
			},
		};
		expect(tokenStyle(semTheme, "variable", ["readonly"])).toEqual({ foreground: "#aaaaaa", fontStyle: "italic" });

		// semanticTokenColors fontStyle-only inherits foreground from TextMate tokenColors:
		const mixedTheme = {
			semanticHighlighting: true,
			tokenColors: [{ scope: "variable.other.readwrite", settings: { foreground: "#555555" } }],
			semanticTokenColors: { "variable.unknown": { underline: true } },
		};
		expect(tokenStyle(mixedTheme, "variable", ["unknown"])).toEqual({ foreground: "#555555", fontStyle: "underline" });
	});

	test("returns null for empty semantic rules such as { italic: false } so TextMate is never overridden", () => {
		const theme = {
			semanticHighlighting: true,
			semanticTokenColors: {
				variable: { italic: false },
				function: {},
			},
		};
		expect(tokenStyle(theme, "variable", [])).toBeNull();
		expect(tokenStyle(theme, "function", [])).toBeNull();
		expect(semanticRules(theme)).toEqual([]);
	});

	test("supports :ssl language qualifiers and ignores non-SSL :lang qualifiers", () => {
		const theme = {
			semanticHighlighting: true,
			semanticTokenColors: {
				variable: "#111111",
				"variable:ssl": "#222222",
				"variable:python": "#999999",
				"function:python": "#888888",
				"*.readonly:typescript": "#777777",
				"*.readonly:ssl": { italic: true },
			},
		};
		expect(tokenStyle(theme, "variable", [])?.foreground).toBe("#222222");
		expect(tokenStyle(theme, "variable", ["readonly"])).toEqual({ foreground: "#222222", fontStyle: "italic" });
		expect(tokenStyle(theme, "function", [])).toBeNull();
	});

	test("translateTokens ignores modifier indices >= 32 instead of wrapping 1 << 32 into bit 0", () => {
		const modifiers = Array.from({ length: 34 }, (_, i) => (i === 32 ? "readonly" : `custom${i}`));
		const legend = { tokenTypes: ["variable"], tokenModifiers: modifiers };
		// Bit 0 is set (custom0), NOT bit 32 (which doesn't fit in 32-bit bitmask).
		// Without the index < 32 guard, `1 << 32` wraps to `1` and falsely enables `readonly`!
		const out = [...translateTokens([0, 0, 4, 0, 1], legend, () => true)];
		expect(out).toEqual([0, 0, 4, LEGEND.tokenTypes.indexOf("variable"), 0]);
	});
});

describe("textmate.ts normalizeMonacoHex and canonical SSL comment spans", () => {
	test("normalizeMonacoHex expands #RGB and #RGBA, strips 8-digit alpha, and rejects invalid colors", () => {
		expect(normalizeMonacoHex("#ABC")).toBe("AABBCC");
		expect(normalizeMonacoHex("#abc")).toBe("aabbcc");
		expect(normalizeMonacoHex("#F0A8")).toBe("FF00AA");
		expect(normalizeMonacoHex("#123456")).toBe("123456");
		expect(normalizeMonacoHex("123456")).toBe("123456");
		expect(normalizeMonacoHex("#123456cc")).toBe("123456");
		expect(normalizeMonacoHex("")).toBeUndefined();
		expect(normalizeMonacoHex(undefined)).toBeUndefined();
		expect(normalizeMonacoHex("#12")).toBeUndefined();
		expect(normalizeMonacoHex("#12345")).toBeUndefined();
		expect(normalizeMonacoHex("#1234567")).toBeUndefined();
		expect(normalizeMonacoHex("#zzzzzz")).toBeUndefined();
		expect(normalizeMonacoHex("red")).toBeUndefined();
		expect(normalizeMonacoHex("rgb(1, 2, 3)")).toBeUndefined();
	});

	test("sslCommentSpans follows canonical ssl.tmLanguage.json rules (ADR 0003)", async () => {
		const wasm = readFileSync(join(import.meta.dir, "../src/view/public/onig.wasm"));
		await oniguruma.loadWASM({ data: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) });
		const rawGrammar = JSON.parse(readFileSync(join(import.meta.dir, "../src/view/public/grammar/ssl.tmLanguage.json"), "utf8"));
		const reg = new Registry({
			onigLib: Promise.resolve({
				createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
				createOnigString: (text) => new oniguruma.OnigString(text),
			}),
			loadGrammar: async (scope) => (scope === "source.ssl" ? rawGrammar : null),
		});
		const sslGrammar = (await reg.loadGrammar("source.ssl"))!;

		const lines = [
			"/* comment */ still comment;", // 0: SSL comments end at `;`, NOT `*/`
			"// not an SSL comment", // 1: no `//` comments in SSL
			'sA := "trailing\\"; /* real comment;', // 2: no `\"` escapes in SSL -> `/* real comment;` IS a comment
			"sB := [/* inside bracket string;];", // 3: bracket string is NOT a comment
			'sC := "multiline start', // 4: multiline double-quoted string start
			"/* inside multiline string;", // 5: still inside string, NOT a comment
			'multiline end";', // 6: closes multiline string
		];

		const spans = sslCommentSpans(lines, sslGrammar)!;
		expect(spans[0]).toEqual([{ from: 0, to: lines[0]!.length }]);
		expect(spans[1]).toEqual([]);
		expect(spans[2]).toEqual([{ from: lines[2]!.indexOf("/*"), to: lines[2]!.length }]);
		expect(spans[3]).toEqual([]);
		expect(spans[4]).toEqual([]);
		expect(spans[5]).toEqual([]);
		expect(spans[6]).toEqual([]);

		// Where a renamed procedure's old name is still written: in comments, as a word of its own, in any letter case.
		const script = ["/* Procedure: DueDate;", ":PROCEDURE DueDay;", 'sName := "DueDate";', "/* DueDates is another name;", "nDays := 1; /* as duedate counts;", ":ENDPROC;"].join("\r\n");
		expect(inComments(script, "DueDate", sslGrammar)).toBe(2);
		expect(inComments(script, "Elsewhere", sslGrammar)).toBe(0);
		// Where only the case was changed, what has the new case is not the old name.
		expect(inComments(script, "duedate", sslGrammar, "DueDate")).toBe(1);
	});
});

describe("hoverSeverity.ts multi-line normalization, linked codes, and line scoping", () => {
	test("normalizes whitespace across multi-line diagnostics", () => {
		const markers = [
			{ message: "Procedure is too long.\nSplit into smaller helpers.", severity: 8, source: "starlims-lsp", code: "SSL010" },
		];
		expect(matchMarkerSeverity("Procedure is too long.\n  Split into   smaller helpers.", "starlims-lsp(SSL010)", markers)).toBe("error");
		expect(matchMarkerSeverity("Procedure is too long. Split into smaller helpers.", "starlims-lsp(SSL010)", markers)).toBe("error");
	});

	test("matches linked code objects rendered with or without parentheses", () => {
		const markers = [
			{ message: "Implicit global", severity: 4, source: "starlims-lsp", code: { value: "SSL002" } },
			{ message: "Implicit global", severity: 8, source: "starlims-lsp", code: { value: "SSL003" } },
		];
		expect(matchMarkerSeverity("Implicit global", "starlims-lsp(SSL002)", markers)).toBe("warning");
		expect(matchMarkerSeverity("Implicit global", "starlims-lspSSL002", markers)).toBe("warning");
		expect(matchMarkerSeverity("Implicit global", "starlims-lspSSL003", markers)).toBe("error");
		expect(matchMarkerSeverity("Implicit global", "starlims-lsp (SSL002)", markers)).toBe("warning");
	});

	test("scopes candidate markers to the hovered line before falling back to all markers", () => {
		const markers = [
			{ message: "Unused variable x", severity: 4, source: "starlims-lsp", code: "SSL020", startLineNumber: 5, endLineNumber: 5 },
			{ message: "Unused variable x", severity: 8, source: "starlims-lsp", code: "SSL020", startLineNumber: 20, endLineNumber: 20 },
		];
		expect(matchMarkerSeverity("Unused variable x", "starlims-lsp(SSL020)", markers, 5)).toBe("warning");
		expect(matchMarkerSeverity("Unused variable x", "starlims-lsp(SSL020)", markers, 20)).toBe("error");
		// Unknown/non-overlapping line falls back to all markers (max severity).
		expect(matchMarkerSeverity("Unused variable x", "starlims-lsp(SSL020)", markers, 99)).toBe("error");
	});

	test("observeMarkerHoverSeverity uses innerText for <br> lines and tracks hovered line via onMouseMove", () => {
		const prevMO = (globalThis as any).MutationObserver;
		let triggerMutation: (() => void) | null = null;
		(globalThis as any).MutationObserver = class {
			constructor(cb: () => void) {
				triggerMutation = cb;
			}
			observe() {}
			disconnect() {}
		};
		try {
			const model = makeFakeModel("a\nb\nc\nd\ne\n", "file:///ws/hover.ssl");
			mockMarkers.set(
				model.uri.toString(),
				new Map([
					[
						"starlims-lsp",
						[
							{ message: "Line 1\nLine 2", severity: 4, source: "starlims-lsp", code: { value: "SSL01" }, startLineNumber: 2, endLineNumber: 2 },
							{ message: "Line 1\nLine 2", severity: 8, source: "starlims-lsp", code: { value: "SSL01" }, startLineNumber: 5, endLineNumber: 5 },
						],
					],
				]),
			);
			const row: any = { dataset: {} };
			const messageEl: any = {
				querySelectorAll: () => [
					// Simulates Monaco rendering `<br>` where textContent lacks newline but innerText has `\n`.
					{ innerText: "Line 1\nLine 2", textContent: "Line 1Line 2" },
					{ innerText: "starlims-lspSSL01", textContent: "starlims-lspSSL01" },
				],
			};
			const markerEl: any = {
				closest: (sel: string) => (sel === ".hover-row" ? row : null),
				querySelector: (sel: string) => (sel.includes(".marker-message") ? messageEl : null),
			};
			const root: any = {
				querySelector: () => root,
				querySelectorAll: () => [markerEl],
			};
			let mouseMoveCb: ((e: any) => void) | null = null;
			const fakeEditor: any = {
				getModel: () => model,
				getDomNode: () => root,
				getPosition: () => ({ lineNumber: 5, column: 1 }),
				onMouseMove: (cb: (e: any) => void) => {
					mouseMoveCb = cb;
					return { dispose() {} };
				},
				onDidChangeModel: () => ({ dispose() {} }),
			};
			const stop = observeMarkerHoverSeverity(fakeEditor);
			// Initially uses cursor line 5 -> error.
			expect(row.dataset.severity).toBe("error");
			// Hovering line 2 updates severity to warning on next mutation.
			mouseMoveCb!({ target: { position: { lineNumber: 2, column: 1 } } });
			triggerMutation!();
			expect(row.dataset.severity).toBe("warning");
			stop();
			model.dispose();
		} finally {
			(globalThis as any).MutationObserver = prevMO;
		}
	});
});

describe("LspProcess stale-pipe isolation, spawn error, and failed state cleanup", () => {
	test("emits failed state on spawn failure and send() stays safe", () => {
		const states: { state: string; message?: string }[] = [];
		const proc = new LspProcess(
			join(rootTmp, "definitely-missing-starlims-lsp-bin"),
			() => {},
			(s) => states.push(s),
		);
		proc.start();
		expect(states.map((s) => s.state)).toEqual(["starting", "failed"]);
		expect(() => proc.send('{"jsonrpc":"2.0","method":"ping"}')).not.toThrow();
		proc.stop();
	});

	test("enters failed state after rapid crashes, clears dead proc, and does not throw on send()", async () => {
		const crashJs = join(rootTmp, "crash-lsp.js");
		writeFileSync(crashJs, `process.stderr.write("fatal boom\\n"); process.exit(1);\n`);
		const crashing = join(rootTmp, process.platform === "win32" ? "crash-lsp.cmd" : "crash-lsp.sh");
		if (process.platform === "win32") {
			writeFileSync(crashing, `@echo off\r\n"${process.execPath}" "${crashJs}" %*\r\n`);
		} else {
			writeFileSync(crashing, `#!/bin/sh\nexec "${process.execPath}" "${crashJs}" "$@"\n`);
			chmodSync(crashing, 0o755);
		}

		const states: { state: string; message?: string }[] = [];
		let resolveFailed!: () => void;
		const failed = new Promise<void>((r) => (resolveFailed = r));
		const proc = new LspProcess(
			crashing,
			() => {},
			(s) => {
				states.push(s);
				if (s.state === "failed") resolveFailed();
			},
		);
		try {
			proc.start();
			await Promise.race([failed, new Promise((_, rej) => setTimeout(() => rej(new Error("did not fail in time")), 4000))]);
			expect(states.at(-1)?.state).toBe("failed");
			expect(() => proc.send('{"jsonrpc":"2.0","method":"afterFail"}')).not.toThrow();
		} finally {
			proc.stop();
		}
	});

	test("drops stale stdout frames from a stopped or restarted subprocess", async () => {
		const markerFile = join(rootTmp, "run-count");
		writeFileSync(markerFile, "");
		const noisyJs = join(rootTmp, "stale-lsp.js");
		writeFileSync(
			noisyJs,
			`const fs = require("node:fs");
const marker = ${JSON.stringify(markerFile)};
fs.appendFileSync(marker, "x\\n");
const count = fs.readFileSync(marker, "utf8").split(/\\r?\\n/).filter(Boolean).length;
if (count === 1) {
  const emitOld = () => {
    process.stdout.write('Content-Length: 14\\r\\n\\r\\n{"gen":"old"}');
    process.exit(0);
  };
  process.on("SIGTERM", emitOld);
  process.stdin.resume();
  process.stdin.on("end", emitOld);
  process.stdout.write('Content-Length: 16\\r\\n\\r\\n{"gen":"first1"}');
  setTimeout(() => process.exit(0), 2500);
} else {
  process.stdin.resume();
  process.stdin.on("end", () => process.exit(0));
  process.stdout.write('Content-Length: 14\\r\\n\\r\\n{"gen":"new1"}');
  setTimeout(() => process.exit(0), 2500);
}
`,
		);
		const noisy = join(rootTmp, process.platform === "win32" ? "stale-lsp.cmd" : "stale-lsp.sh");
		if (process.platform === "win32") {
			writeFileSync(noisy, `@echo off\r\n"${process.execPath}" "${noisyJs}" %*\r\n`);
		} else {
			writeFileSync(noisy, `#!/bin/sh\nexec "${process.execPath}" "${noisyJs}" "$@"\n`);
			chmodSync(noisy, 0o755);
		}

		const received: string[] = [];
		let gotFirst!: () => void;
		let gotNew!: () => void;
		const pFirst = new Promise<void>((r) => (gotFirst = r));
		const pNew = new Promise<void>((r) => (gotNew = r));

		const proc = new LspProcess(
			noisy,
			(msg) => {
				received.push(msg);
				if (msg.includes("first1")) gotFirst();
				if (msg.includes("new1")) gotNew();
			},
			() => {},
		);
		try {
			proc.start();
			await Promise.race([pFirst, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out first1")), 3000))]);
			proc.restart();
			await Promise.race([pNew, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out new1")), 3000))]);
			await new Promise((r) => setTimeout(r, 80));
			expect(received).toContain('{"gen":"first1"}');
			expect(received).toContain('{"gen":"new1"}');
			expect(received.some((m) => m.includes('"old"'))).toBe(false);
		} finally {
			proc.stop();
		}
	});
});

describe("LspClient send rejection and server request JSON-RPC error responses", () => {
	test("request() rejects immediately and cleans up pending entry when send fails", async () => {
		let deliver!: (text: string) => void;
		const client = new LspClient({
			send: () => Promise.reject(new Error("pipe closed")),
			onMessage: (listener) => {
				deliver = listener;
			},
		});
		await expect(client.request("textDocument/hover", {})).rejects.toThrow("pipe closed");
		// Delivering a late response for id 1 must be a safe no-op.
		expect(() => deliver(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { contents: "late" } }))).not.toThrow();
	});

	test("server->client request handler throwing or rejecting returns JSON-RPC -32603 error response", async () => {
		const sent: any[] = [];
		let deliver!: (text: string) => void;
		const client = new LspClient({
			send: async (raw) => {
				sent.push(JSON.parse(raw));
			},
			onMessage: (listener) => {
				deliver = listener;
			},
		});

		client.onRequest("sync/boom", () => {
			throw new Error("sync failure");
		});
		client.onRequest("async/boom", async () => {
			throw new Error("async failure");
		});
		client.onRequest("ok/false", () => false);
		client.onRequest("ok/undef", () => undefined);

		deliver(JSON.stringify({ jsonrpc: "2.0", id: 10, method: "sync/boom", params: {} }));
		deliver(JSON.stringify({ jsonrpc: "2.0", id: 11, method: "async/boom", params: {} }));
		deliver(JSON.stringify({ jsonrpc: "2.0", id: 12, method: "ok/false", params: {} }));
		deliver(JSON.stringify({ jsonrpc: "2.0", id: 13, method: "ok/undef", params: {} }));

		await new Promise((r) => setTimeout(r, 20));
		expect([...sent].sort((a, b) => a.id - b.id)).toEqual([
			{ jsonrpc: "2.0", id: 10, error: { code: -32603, message: "sync failure" } },
			{ jsonrpc: "2.0", id: 11, error: { code: -32603, message: "async failure" } },
			{ jsonrpc: "2.0", id: 12, result: false },
			{ jsonrpc: "2.0", id: 13, result: null },
		]);
	});
});

describe("session.ts toMinimalEdits, multi-owner diagnostics, and untrack owner cleanup", () => {
	test("toMinimalEdits handles pure EOF insertion, out-of-range clamping, and same-line multi-edits", () => {
		// Pure EOF insertion (trailing newline / extra line):
		const m1 = makeFakeModel("line1\nline2", "file:///ws/eof.ssl");
		const eofEdits = toMinimalEdits(m1, [
			{ range: { start: { line: 0, character: 0 }, end: { line: 99, character: 0 } }, newText: "line1\nline2\nline3" },
		]);
		expect(m1.applyEdits(eofEdits)).toBe("line1\nline2\nline3");
		m1.dispose();

		// Multiple edits touching the same line do not expand into overlapping whole-line edits:
		const m2 = makeFakeModel("a:=1;b:=2;\n", "file:///ws/same-line.ssl");
		const multiEdits = toMinimalEdits(m2, [
			{ range: { start: { line: 0, character: 1 }, end: { line: 0, character: 3 } }, newText: " := " },
			{ range: { start: { line: 0, character: 6 }, end: { line: 0, character: 8 } }, newText: " := " },
		]);
		expect(multiEdits.length).toBe(2);
		expect(m2.applyEdits(multiEdits)).toBe("a := 1;b := 2;\n");
		m2.dispose();
	});

	test("publishFindings tracks diagnostics per owner without clobbering other owners", () => {
		const model = makeFakeModel("x;\n", "file:///ws/multi-owner.ssl");
		const uri = model.uri.toString();
		publishFindings(model, "ownerA", [{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 1, message: "A err" }]);
		publishFindings(model, "ownerB", [{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 2, message: "B warn" }]);
		flush();
		expect(diagnostics[uri]?.map((d) => d.message)).toEqual(["A err", "B warn"]);

		publishFindings(model, "ownerA", null);
		flush();
		expect(diagnostics[uri]?.map((d) => d.message)).toEqual(["B warn"]);

		publishFindings(model, "ownerB", null);
		flush();
		expect(diagnostics[uri]).toBeUndefined();
		model.dispose();
	});

	test("LspSession.untrack clears starlims-lsp markers and reset() clears LSP diagnostics", () => {
		const sess = new LspSession();
		const model = makeFakeModel("x;\n", "file:///ws/untrack.ssl");
		const uri = model.uri.toString();
		sess.track(model);
		// Simulate server diagnostics published under starlims-lsp owner.
		(sess as any).publish({
			uri,
			diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 1, message: "Bad token" }],
		});
		flush();
		expect(mockMarkers.get(uri)?.get("starlims-lsp")?.length).toBe(1);
		expect(diagnostics[uri]?.length).toBe(1);

		sess.untrack(model);
		flush();
		expect(mockMarkers.get(uri)?.get("starlims-lsp")).toEqual([]);
		expect(diagnostics[uri]).toBeUndefined();

		// What the server sends for a document after it was told of the close is not put back.
		(sess as any).publish({
			uri,
			diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 2, message: "Late" }],
		});
		flush();
		expect(diagnostics[uri]).toBeUndefined();

		// Tracked again, publish again and verify reset() clears LSP diagnostics and markers.
		sess.track(model);
		(sess as any).publish({
			uri,
			diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 2, message: "Warn" }],
		});
		flush();
		expect(diagnostics[uri]?.length).toBe(1);
		sess.reset();
		flush();
		expect(mockMarkers.get(uri)?.get("starlims-lsp")).toEqual([]);
		expect(diagnostics[uri]).toBeUndefined();
		model.dispose();
	});
});

describe("LspSession: where a document's comments and names are (starlims-lsp 0.32.0, ssl/lexicalTokens)", () => {
	const LEGEND_032 = { tokenTypes: ["function", "method", "parameter", "variable", "property", "class", "label"], tokenModifiers: ["declaration", "defaultLibrary", "readonly", "public", "unknown"] };
	const comment = { kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } } };

	/** A session over a server that is not there: what it sends is kept, and what it is answered is given. */
	async function fakeServer(ssl: Record<string, number>, answer: (method: string, params: any) => any) {
		const sess = new LspSession();
		const sent: { method: string; params: any }[] = [];
		(sess.client as any).notify = (method: string, params: any) => void sent.push({ method, params });
		(sess.client as any).request = async (method: string, params: any) => {
			sent.push({ method, params });
			if (method === "initialize") return { capabilities: { experimental: { ssl }, semanticTokensProvider: { legend: LEGEND_032 } } };
			return answer(method, params);
		};
		return { sess, sent };
	}
	/** A model whose text can be said to have changed, as an edit says it to the session. */
	function tracked(sess: InstanceType<typeof LspSession>, uri: string) {
		const model = makeFakeModel("/* a note;\nnA := 1;", uri);
		let changed: (event: any) => void = () => {};
		model.onDidChangeContent = (listener: (event: any) => void) => {
			changed = listener;
			return { dispose() {} };
		};
		sess.track(model);
		return { model, edit: () => changed({ changes: [{ range: new MockRange(2, 1, 2, 1), rangeLength: 0, text: " " }] }) };
	}

	test("the tokens of the text as it is, and nothing for a text that changed while it was asked", async () => {
		let onAsk = () => {};
		const { sess, sent } = await fakeServer({ lexicalTokens: 1 }, (method) => {
			if (method !== "ssl/lexicalTokens") return null;
			onAsk();
			return { uri: "file:///ws/lex-a.ssl", version: 1, tokens: [comment] };
		});
		const { model, edit } = tracked(sess, "file:///ws/lex-a.ssl");
		await sess.start("/ws");
		expect(await sess.lexicalTokens(model)).toEqual([comment]);
		expect(sent.at(-1)).toEqual({ method: "ssl/lexicalTokens", params: { textDocument: { uri: model.uri.toString() } } });

		// An edit goes to the server while the answer is on its way: the ranges are of the text before it.
		onAsk = edit;
		expect(await sess.lexicalTokens(model)).toBeNull();
		expect(sent.some((m) => m.method === "textDocument/didChange" && m.params.textDocument.version === 2)).toBe(true);
		model.dispose();
	});

	test("nothing, and no question, from a server without the request or for a document it does not hold", async () => {
		const older = await fakeServer({ syntaxTree: 1, callGraph: 1 }, () => ({ version: 1, tokens: [comment] }));
		const held = tracked(older.sess, "file:///ws/lex-b.ssl");
		await older.sess.start("/ws");
		expect(await older.sess.lexicalTokens(held.model)).toBeNull();
		expect(await older.sess.scratchLexical("/* a note;")).toBeNull();
		expect(older.sent.some((m) => m.method === "ssl/lexicalTokens")).toBe(false);
		held.model.dispose();

		const newer = await fakeServer({ lexicalTokens: 1 }, () => ({ version: 1, tokens: [comment] }));
		await newer.sess.start("/ws");
		const stray = makeFakeModel("/* a note;", "file:///ws/lex-c.ssl");
		expect(await newer.sess.lexicalTokens(stray)).toBeNull();
		expect(await newer.sess.nameTokens(stray)).toBeNull();
		expect(newer.sent.some((m) => m.method === "ssl/lexicalTokens" || m.method === "textDocument/semanticTokens/full")).toBe(false);
		stray.dispose();
	});

	test("the names come with the types and modifiers of the server's own legend", async () => {
		const { sess } = await fakeServer({ lexicalTokens: 1 }, (method) => (method === "textDocument/semanticTokens/full" ? { data: [1, 0, 2, 6, 1] } : null));
		const { model } = tracked(sess, "file:///ws/lex-d.ssl");
		await sess.start("/ws");
		// `label` is not coloured by every theme, and `translateTokens` drops what is not: this one keeps every name.
		expect(await sess.nameTokens(model)).toEqual([{ line: 1, character: 0, length: 2, type: "label", modifiers: ["declaration"] }]);
		model.dispose();
	});

	test("a text that is not open is asked about under a scratch name with the file's own ending, and closed again", async () => {
		const { sess, sent } = await fakeServer({ lexicalTokens: 1 }, (method) => (method === "ssl/lexicalTokens" ? { version: 1, tokens: [comment] } : null));
		await sess.start("/ws");
		expect(await sess.scratchLexical("/* a note;", "Orders.ds")).toEqual([comment]);
		await sess.scratchLexical("/* a note;", "Legacy.ssl.txt");
		await sess.scratchLexical("/* a note;", "Rules.srvscr");
		await sess.scratchLexical("/* a note;");
		const opened = sent.filter((m) => m.method === "textDocument/didOpen").map((m) => m.params.textDocument.uri as string);
		expect(opened.map((uri) => uri.replace(/^.*\/\.ssl-studio\/lexical-\d+/, ""))).toEqual([".ds", ".ssl.txt", ".srvscr", ".ssl"]);
		expect(opened.every((uri) => uri.includes("/ws/.ssl-studio/lexical-"))).toBe(true);
		expect(sent.filter((m) => m.method === "textDocument/didClose").map((m) => m.params.textDocument.uri)).toEqual(opened);
		// Each is asked about between its opening and its closing.
		expect(sent.filter((m) => !["initialize", "initialized"].includes(m.method)).map((m) => m.method).slice(0, 3)).toEqual(["textDocument/didOpen", "ssl/lexicalTokens", "textDocument/didClose"]);
	});
});

describe("The code editor's everyday editing: completion ranges, format on save, scripts not yet saved", () => {
	test("toSmallEdits makes the formatter's text and leaves alone the lines it did not change", async () => {
		const { toSmallEdits } = await import("../src/view/lsp/session");
		const before = [":PROCEDURE  foo ;", ":DECLARE x;", "x:=5 ;", ":RETURN x;", ":ENDPROC;", "", "y := 1;"];
		const after = [":PROCEDURE foo;", "\t:DECLARE x;", "", "\tx := 5;", "\t:RETURN x;", ":ENDPROC;"];
		for (const eol of ["\n", "\r\n"]) {
			const model = makeFakeModel(before.join(eol), `file:///ws/small-${eol.length}.ssl`, eol);
			// As the server sends a range formatting: one edit over the whole range, its lines ended with a bare LF.
			const edits = toSmallEdits(model, [{ range: { start: { line: 0, character: 0 }, end: { line: 4, character: 9 } }, newText: after.join("\n") }]);
			// The line typed last ("x:=5 ;", line 3) is changed within itself, before its semicolon: a cursor at its end stays.
			const onTyped = edits.filter((e) => e.range.endLineNumber === 3);
			expect(onTyped.length).toBeGreaterThan(0);
			expect(onTyped.every((e) => e.range.startLineNumber === 3 && e.range.endColumn <= 6)).toBe(true);
			// ":ENDPROC;" and what follows the range are the same: nothing reaches them.
			expect(edits.every((e) => e.range.endLineNumber < 5)).toBe(true);
			expect(edits.every((e) => !/(^|[^\r])\n/.test(e.text ?? "") || eol === "\n")).toBe(true);
			expect(model.applyEdits(edits)).toBe([...after, "", "y := 1;"].join(eol));
			model.dispose();
		}
	});

	test("toSmallEdits gives lines only added or only taken out as the one edit they are, and nothing for no change", async () => {
		const { toSmallEdits } = await import("../src/view/lsp/session");
		const whole = (text: string, newText: string, name: string) => {
			const model = makeFakeModel(text, `file:///ws/${name}.ssl`);
			const edits = toSmallEdits(model, [{ range: { start: { line: 0, character: 0 }, end: { line: 99, character: 0 } }, newText }]);
			const out = model.applyEdits(edits);
			model.dispose();
			return { edits, out };
		};
		expect(whole("a;\nb;", "a;\n\nb;", "added").out).toBe("a;\n\nb;");
		expect(whole("a;\n\n\nb;", "a;\nb;", "taken").out).toBe("a;\nb;");
		expect(whole("a;\nb;", "a;\nb;", "same").edits).toEqual([]);
	});

	test("the session asks once for a document's symbols for each version, leaves out its own scratch copies from a symbol search, and takes no findings for a closed document", async () => {
		const { session: shared } = await import("../src/view/lsp/session");
		const request = shared.request;
		const asked: string[] = [];
		(shared as any).request = async (method: string) => {
			asked.push(method);
			if (method === "textDocument/documentSymbol") return [{ name: "Main", kind: 12, range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } }, selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } } }];
			if (method === "workspace/symbol") return [{ name: "Main", kind: 12, location: { uri: "file:///ws/a.ssl", range: {} } }, { name: "Main", kind: 12, location: { uri: "file:///ws/.ssl-studio/format-3.ssl", range: {} } }];
			return null;
		};
		try {
			const model = makeFakeModel(":PROCEDURE Main;\n:ENDPROC;", "file:///ws/symbols.ssl");
			let version = 1;
			model.getVersionId = () => version;
			const [one, two] = await Promise.all([shared.documentSymbols(model), shared.documentSymbols(model)]);
			expect(asked.filter((m) => m === "textDocument/documentSymbol").length).toBe(1);
			// Each asker has a copy of its own.
			expect(one).not.toBe(two);
			expect(one.map((s) => s.name)).toEqual(["Main"]);
			version = 2;
			await shared.documentSymbols(model);
			expect(asked.filter((m) => m === "textDocument/documentSymbol").length).toBe(2);
			model.dispose();

			expect((await shared.workspaceSymbols("")).map((s) => s.location.uri)).toEqual(["file:///ws/a.ssl"]);

			// What the server found in the edit before a close comes after the close: it is not put back.
			const { diagnostics } = await import("../src/view/lsp/session");
			(shared as any).publish({ uri: "file:///ws/closed.ssl", diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: "late", severity: 1 }] });
			expect(Object.keys(diagnostics).some((uri) => uri.includes("closed.ssl"))).toBe(false);
		} finally {
			(shared as any).request = request;
		}
	});

	test("a symbol search past the server's cap is matched loosely over the open documents' own symbol lists", async () => {
		const { session: shared, WORKSPACE_SYMBOL_CAP } = await import("../src/view/lsp/session");
		const request = shared.request;
		const versions: Map<string, number> = (shared as any).versions;
		const openUri = "file:///ws/open.ssl";
		const range = { start: { line: 4, character: 0 }, end: { line: 9, character: 0 } };
		const symbol = (name: string, uri: string) => ({ name, kind: 12, location: { uri, range } });
		let total = 3;
		const asked: string[] = [];
		(shared as any).request = async (method: string) => {
			asked.push(method);
			// Procedures sit in a region, and a procedure's own children are not procedures.
			if (method === "textDocument/documentSymbol") return [{ name: "Counting", kind: 3, range, children: [{ name: "AddWorkingDays", kind: 12, range, children: [{ name: "nDays", kind: 13, range }] }] }];
			return Array.from({ length: total }, (_, i) => symbol(`Proc${i}`, `file:///ws/f${i}.ssl`));
		};
		const model = makeFakeModel(":PROCEDURE AddWorkingDays;\n:ENDPROC;", openUri);
		versions.set(openUri, 1);
		try {
			const small = await shared.looseSymbols();
			expect(small.capped).toBe(false);
			expect(small.loose).toBe(small.all);
			expect(asked).not.toContain("textDocument/documentSymbol");
			// At the cap, which symbols the server listed is chance, open documents' too.
			total = WORKSPACE_SYMBOL_CAP;
			const large = await shared.looseSymbols();
			expect(large.capped).toBe(true);
			expect(large.all.length).toBe(WORKSPACE_SYMBOL_CAP);
			expect(large.loose).toEqual([{ name: "AddWorkingDays", kind: 12, location: { uri: openUri, range } }]);
		} finally {
			versions.delete(openUri);
			model.dispose();
			(shared as any).request = request;
		}
	});

	test("a format of a script that the server refuses is kept, for \"Format document\" to say why", async () => {
		const { registerProviders, session: shared, sslFormatFailure } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		let provider: any;
		const languages = monaco.languages as any;
		const registered = languages.registerDocumentFormattingEditProvider;
		languages.registerDocumentFormattingEditProvider = (_language: string, given: any) => ((provider = given), { dispose() {} });
		registerProviders();
		languages.registerDocumentFormattingEditProvider = registered;
		const request = shared.request;
		const model = makeFakeModel(":RETURN 1;", "file:///ws/refused.ssl");
		try {
			(shared as any).request = async () => {
				throw new Error("the document could not be read to its end");
			};
			expect(await provider.provideDocumentFormattingEdits(model, { tabSize: 4, insertSpaces: false })).toEqual([]);
			expect(sslFormatFailure(model)).toBe("the document could not be read to its end");
			(shared as any).request = async () => [];
			await provider.provideDocumentFormattingEdits(model, { tabSize: 4, insertSpaces: false });
			expect(sslFormatFailure(model)).toBeUndefined();
		} finally {
			(shared as any).request = request;
			model.dispose();
		}
	});

	test("a completion for a document closed, or made shorter, while the server was asked gives nothing, and raises nothing", async () => {
		const { registerProviders, session: shared } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		let provider: any;
		const languages = monaco.languages as any;
		const registered = languages.registerCompletionItemProvider;
		languages.registerCompletionItemProvider = (_language: string, given: any) => ((provider = given), { dispose() {} });
		registerProviders();
		languages.registerCompletionItemProvider = registered;
		const request = shared.request;
		const model = makeFakeModel("Le", "file:///ws/closing.ssl");
		// The tab is closed while the server works out its answer: the document is gone when the answer comes.
		(shared as any).request = async () => (model.dispose(), { items: [{ label: "Len", kind: 3, insertText: "Len" }] });
		// What read it then: a closed document's text raises, as Monaco's does ("TextModelPart is disposed!").
		model.getWordUntilPosition = () => {
			if (model.isDisposed()) throw new Error("TextModelPart is disposed!");
			return { word: "Le", startColumn: 1, endColumn: 3 };
		};
		try {
			expect(await provider.provideCompletionItems(model, { lineNumber: 1, column: 3 }, { triggerKind: 0 })).toEqual({ suggestions: [] });
			// Undone meanwhile: the line it was asked for is not there any more.
			const shorter = makeFakeModel("x := 1;", "file:///ws/shorter.ssl");
			(shared as any).request = async () => ({ items: [{ label: "Len", kind: 3, insertText: "Len" }] });
			shorter.getLineContent = (line: number) => {
				if (line > shorter.getLineCount()) throw new Error("Illegal value for lineNumber");
				return "x := 1;";
			};
			expect(await provider.provideCompletionItems(shorter, { lineNumber: 4, column: 3 }, { triggerKind: 0 })).toEqual({ suggestions: [] });
		} finally {
			(shared as any).request = request;
		}
	});

	test("Format Selection gives the selected lines as a format of the whole document leaves them, and only those", async () => {
		const { registerProviders, session: shared } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		let provider: any;
		const languages = monaco.languages as any;
		const registered = languages.registerDocumentRangeFormattingEditProvider;
		languages.registerDocumentRangeFormattingEditProvider = (_language: string, given: any) => ((provider = given), { dispose() {} });
		registerProviders();
		languages.registerDocumentRangeFormattingEditProvider = registered;
		// Line 4 is at the wrong depth, line 5 at the right one; line 2 is wrong too, and is not selected.
		const text = ":PROCEDURE A;\n:PARAMETERS x;\n\t:IF x > 1;\ny := 1;\n\t\tz := 3;\n\t:ENDIF;\n:ENDPROC;";
		const formatted = ":PROCEDURE A;\n\t:PARAMETERS x;\n\t:IF x > 1;\n\t\ty := 1;\n\t\tz := 3;\n\t:ENDIF;\n:ENDPROC;";
		const request = shared.request;
		const asked: string[] = [];
		const answers: Record<string, unknown> = {
			"textDocument/formatting": [{ range: { start: { line: 0, character: 0 }, end: { line: 6, character: 9 } }, newText: formatted }],
			// What the server's range format gives for lines 4 and 5: both from the first one's depth.
			"textDocument/rangeFormatting": [{ range: { start: { line: 3, character: 0 }, end: { line: 4, character: 9 } }, newText: "y := 1;\nz := 3;" }],
		};
		(shared as any).request = async (method: string) => (asked.push(method), answers[method] ?? null);
		const select = async (startLine: number, endLine: number, endColumn: number) => {
			const model = makeFakeModel(text, "file:///ws/select.ssl");
			const edits = await provider.provideDocumentRangeFormattingEdits(model, new MockRange(startLine, 1, endLine, endColumn), { tabSize: 4, insertSpaces: false });
			const out = model.applyEdits(edits.map((e: any) => ({ range: new MockRange(e.range.startLineNumber, e.range.startColumn, e.range.endLineNumber, e.range.endColumn), text: e.text })));
			model.dispose();
			return out.split("\n");
		};
		try {
			const lines = await select(4, 5, 9);
			expect(lines[3]).toBe("\t\ty := 1;");
			expect(lines[4]).toBe("\t\tz := 3;");
			// What was not selected is as it was.
			expect(lines[1]).toBe(":PARAMETERS x;");
			expect(asked).toEqual(["textDocument/formatting"]);
			// A selection that ends at the very start of a line does not take that line in.
			expect((await select(1, 3, 1))[1]).toBe("\t:PARAMETERS x;");
			expect((await select(1, 3, 1))[3]).toBe("y := 1;");
			// With no whole-document format to be had, the range format, as before.
			asked.length = 0;
			delete answers["textDocument/formatting"];
			(shared as any).request = async (method: string) => {
				asked.push(method);
				if (method === "textDocument/formatting") throw new Error("not this time");
				return answers[method] ?? null;
			};
			expect((await select(4, 5, 9))[4]).toBe("z := 3;");
			expect(asked).toEqual(["textDocument/formatting", "textDocument/rangeFormatting"]);
		} finally {
			(shared as any).request = request;
		}
	});

	test("a completion with no range from the server replaces the punctuation typed before the word, and is still found by it", async () => {
		const { registerProviders, session: shared } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		let provider: any;
		const languages = monaco.languages as any;
		const registered = languages.registerCompletionItemProvider;
		languages.registerCompletionItemProvider = (_language: string, given: any) => ((provider = given), { dispose() {} });
		registerProviders();
		languages.registerCompletionItemProvider = registered;

		const items = [
			{ label: ":WHILE", kind: 14, insertText: ":WHILE", insertTextFormat: 1 },
			{ label: "while", kind: 15, insertText: ":WHILE ${1:condition};\n\t${0}\n:ENDWHILE;", insertTextFormat: 2 },
			{ label: "WhileAway", kind: 3, insertText: "WhileAway", insertTextFormat: 1 },
			{ label: ".T.", kind: 21, insertText: ".T.", insertTextFormat: 1 },
			{ label: ":WITH", kind: 14, textEdit: { newText: ":WITH", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } } },
		];
		const request = shared.request;
		const asked: any[] = [];
		(shared as any).request = async (_method: string, params: any) => (asked.push(params), { items });
		try {
			const ask = async (line: string, context?: { triggerKind: number; triggerCharacter?: string }) => {
				const model = makeFakeModel(line, "file:///ws/complete.ssl");
				const start = line.length - (/[A-Za-z0-9_]*$/.exec(line)?.[0].length ?? 0);
				model.getLineContent = () => line;
				model.getWordUntilPosition = () => ({ word: line.slice(start), startColumn: start + 1, endColumn: line.length + 1 });
				const result = await provider.provideCompletionItems(model, { lineNumber: 1, column: line.length + 1 }, context);
				model.dispose();
				return Object.fromEntries(result.suggestions.map((s: any) => [s.label, s])) as Record<string, any>;
			};
			const cols = (s: any) => [s.range.startColumn, s.range.endColumn];

			// ":wh": the keyword takes the colon with it; so does the snippet, which is found by ":wh" for it.
			const afterColon = await ask(":wh");
			expect(cols(afterColon[":WHILE"])).toEqual([1, 4]);
			expect(afterColon[":WHILE"].filterText).toBeUndefined();
			expect(cols(afterColon.while)).toEqual([1, 4]);
			expect(afterColon.while.filterText).toBe(":while");
			// A name that opens with no punctuation replaces the word alone, as before.
			expect(cols(afterColon.WhileAway)).toEqual([2, 4]);
			expect(cols(afterColon[".T."])).toEqual([2, 4]);
			// A range the server names is the server's.
			expect(cols(afterColon[":WITH"])).toEqual([1, 4]);

			// "wh" with no colon typed: nothing before the word to take.
			const bare = await ask("\twh");
			expect(cols(bare[":WHILE"])).toEqual([2, 4]);
			expect(cols(bare.while)).toEqual([2, 4]);
			expect(bare.while.filterText).toBeUndefined();

			// A colon alone, and a dot before a word.
			expect(cols((await ask("x := 1;:"))[":WHILE"])).toEqual([8, 9]);
			const afterDot = await ask("b := .t");
			expect(cols(afterDot[".T."])).toEqual([6, 8]);
			expect(cols(afterDot[":WHILE"])).toEqual([7, 8]);

			// The server is told what set the list off, in the protocol's numbers (the editor's plus one): it
			// answers a typed ":" with members or keywords, and with nothing said it gave everything it knows.
			asked.length = 0;
			await ask("oMail:", { triggerKind: 1, triggerCharacter: ":" });
			await ask("wh", { triggerKind: 0 });
			await ask("wh", { triggerKind: 2 });
			await ask("wh");
			expect(asked.map((params) => params.context)).toEqual([{ triggerKind: 2, triggerCharacter: ":" }, { triggerKind: 1 }, { triggerKind: 3 }, { triggerKind: 1 }]);
			expect(asked[0].position).toEqual({ line: 0, character: 6 });
		} finally {
			(shared as any).request = request;
		}
	});

	test("a rename the server makes nothing of is said, with what was asked; one it makes is not", async () => {
		const { registerProviders, renameFailure, renameRefusal, session: shared } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		let provider: any;
		const languages = monaco.languages as any;
		const registered = languages.registerRenameProvider;
		languages.registerRenameProvider = (_language: string, given: any) => ((provider = given), { dispose() {} });
		const told: string[] = [];
		registerProviders((text) => void told.push(text));
		languages.registerRenameProvider = registered;

		const model = makeFakeModel("dResult := dStart + nCount;", "file:///ws/rename.ssl");
		const uri = model.uri.toString();
		const at = { lineNumber: 1, column: 3 };
		const whole = { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } };
		const request = shared.request;
		const ensureModel = shared.ensureModel;
		let answer: (method: string) => any = () => null;
		(shared as any).request = async (method: string) => answer(method);
		shared.ensureModel = async () => model;
		try {
			// Before the editor asks for the name: with no name from the server, the new one alone is said.
			expect(await provider.provideRenameEdits(model, at, "IF")).toEqual({ edits: [], rejectReason: renameRefusal("", "IF") });
			expect(told).toEqual(["The language server would not take “IF” as the new name. Nothing was changed."]);

			// The editor asks where the name is, then for the edits. No answer, and an answer with nothing in it.
			answer = (method) => (method === "textDocument/prepareRename" ? { range: whole, placeholder: "dResult" } : null);
			expect((await provider.resolveRenameLocation(model, at)).text).toBe("dResult");
			told.length = 0;
			expect(await provider.provideRenameEdits(model, at, "IF")).toEqual({ edits: [], rejectReason: renameRefusal("dResult", "IF") });
			answer = () => ({ changes: { [uri]: [] }, documentChanges: [{ textDocument: { uri }, edits: [] }] });
			expect((await provider.provideRenameEdits(model, at, "my-var")).rejectReason).toBe(renameRefusal("dResult", "my-var"));
			expect(told).toEqual(["The language server would not rename “dResult” to “IF”. Nothing was changed.", "The language server would not rename “dResult” to “my-var”. Nothing was changed."]);

			// The name asked about in one document is not said of a rename in another.
			const other = makeFakeModel("x := 1;", "file:///ws/other.ssl");
			answer = () => null;
			expect((await provider.provideRenameEdits(other, at, "IF")).rejectReason).toBe(renameRefusal("", "IF"));
			other.dispose();

			// A failure is said in the server's words, where it gave any.
			told.length = 0;
			answer = () => {
				throw new Error("“IF” is a keyword.");
			};
			expect(await provider.provideRenameEdits(model, at, "IF")).toEqual({ edits: [], rejectReason: "Nothing was renamed: “IF” is a keyword." });
			expect(told).toEqual(["Nothing was renamed: “IF” is a keyword."]);
			// A refusal with a reason (a name already in use, since starlims-lsp 0.35.0) is one sentence, not "Nothing was
			// renamed: cannot rename: ...".
			told.length = 0;
			answer = () => {
				throw new Error("cannot rename: 'nCount' is already used where this symbol is");
			};
			expect(await provider.provideRenameEdits(model, at, "nCount")).toEqual({ edits: [], rejectReason: "Cannot rename: 'nCount' is already used where this symbol is." });
			expect(told).toEqual(["Cannot rename: 'nCount' is already used where this symbol is."]);
			expect(renameFailure(new Error("Cannot rename: in use."))).toBe("Cannot rename: in use.");
			expect(renameFailure(new Error("cannot rename: "))).toBe("Nothing was renamed: cannot rename:");
			expect(renameFailure(null)).toBe("Nothing was renamed: the language server did not answer.");
			expect(renameFailure(new Error("  "))).toBe("Nothing was renamed: the language server did not answer.");

			// A rename the server makes: its edits, in whichever of the protocol's two ways it gives them, and not a word.
			told.length = 0;
			for (const given of [{ changes: { [uri]: [{ range: whole, newText: "dOut" }] } }, { documentChanges: [{ textDocument: { uri }, edits: [{ range: whole, newText: "dOut" }] }] }]) {
				answer = () => given;
				const made = await provider.provideRenameEdits(model, at, "dOut");
				expect(made.rejectReason).toBeUndefined();
				expect(made.edits.map((e: any) => [e.resource.toString(), e.textEdit.text, e.textEdit.range.startColumn, e.textEdit.range.endColumn])).toEqual([[uri, "dOut", 1, 8]]);
			}
			expect(told).toEqual([]);

			// The server gives no name to change on a class's own: its file is what it is called by, and that is asked for.
			const scratchTree = shared.scratchTree;
			const onClassRename = shared.onClassRename;
			const asked: string[] = [];
			shared.onClassRename = (path) => void asked.push(path);
			shared.scratchTree = async () => [{ kind: "banner" }, { kind: "statement", keyword: "CLASS", range: { start: { line: 1, character: 0 }, end: { line: 1, character: 19 } } }];
			answer = () => null;
			const sheet = makeFakeModel("/* A sheet;\n:CLASS PillowSheet;\n:DECLARE sName;", "file:///ws/PillowSheet.ssl");
			expect((await provider.resolveRenameLocation(sheet, { lineNumber: 2, column: 10 })).rejectReason).toContain("by the name of its file");
			expect(asked).toEqual([sheet.uri.fsPath]);
			// Anywhere else there is nothing to rename, as before, and nothing is asked for.
			expect((await provider.resolveRenameLocation(sheet, { lineNumber: 3, column: 10 })).rejectReason).toBe("Nothing to rename here.");
			shared.scratchTree = async () => [{ kind: "statement", keyword: "DECLARE", range: { start: { line: 1, character: 0 }, end: { line: 1, character: 19 } } }];
			expect((await provider.resolveRenameLocation(sheet, { lineNumber: 2, column: 10 })).rejectReason).toBe("Nothing to rename here.");
			expect(asked).toHaveLength(1);
			sheet.dispose();
			Object.assign(shared, { scratchTree, onClassRename });

			// A model that is no document of the user's has nothing to rename, and that is said too.
			const preview = makeFakeModel("x := 1;", "inmemory://model/7");
			expect((await provider.provideRenameEdits(preview, at, "y")).rejectReason).toBe("Nothing to rename here.");
			expect(told).toEqual(["Nothing to rename here."]);
			preview.dispose();
		} finally {
			(shared as any).request = request;
			shared.ensureModel = ensureModel;
			model.dispose();
		}
	});

	test("a rename asked for on a class's own name is one of its file, in a region too, and nowhere else on the page", async () => {
		const { registerProviders, session: shared } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		let provider: any;
		const languages = monaco.languages as any;
		const registered = languages.registerRenameProvider;
		languages.registerRenameProvider = (_language: string, given: any) => ((provider = given), { dispose() {} });
		registerProviders(() => {});
		languages.registerRenameProvider = registered;
		const { request, ensureModel, scratchTree, onClassRename } = shared;
		const server = formatter(pinnedServer()!);
		const asked: string[] = [];
		shared.onClassRename = (path) => void asked.push(path);
		shared.ensureModel = async () => null as any;
		let count = 0;
		shared.scratchTree = async (text) => {
			const uri = `file:///ws/.ssl-studio/tree-${++count}.ssl`;
			await server.open(uri, text);
			return (await server.ask("ssl/syntaxTree", { textDocument: { uri } })).nodes;
		};
		/** The places on the page, a line and a column, where asking for a new name asks for the file's. */
		const places = async (text: string) => {
			const sheet = makeFakeModel(text, "file:///ws/PillowSheet.ssl");
			(shared as any).request = (method: string, { position }: any) => server.at(method, text, position);
			const found: string[] = [];
			const lines = text.split("\n");
			for (const [index, line] of lines.entries()) {
				for (const column of new Set([1, 2, line.indexOf(" ") + 3, line.length, line.length + 1])) {
					asked.length = 0;
					const answer = await provider.resolveRenameLocation(sheet, { lineNumber: index + 1, column });
					if (asked.length) found.push(`${index + 1}:${column}`);
					expect(asked).toEqual(answer.rejectReason?.includes("by the name of its file") ? [sheet.uri.fsPath] : []);
				}
			}
			sheet.dispose();
			return found;
		};
		try {
			expect(await places("/* A sheet;\n:CLASS PillowSheet;\n:DECLARE sName;\n")).toEqual(["2:1", "2:2", "2:9", "2:19"]);
			expect(await places("/* region Head;\n/* A sheet;\n\t:CLASS PillowSheet;\n/* endregion;\n:DECLARE sName;\n")).toEqual(["3:2", "3:10", "3:20"]);
			// In a region of a region, below one that has none.
			expect(await places("/* region Head;\n/* A sheet;\n/* endregion;\n/* region A;\n/* region B;\n:CLASS PillowSheet;\n/* endregion;\n/* endregion;\n:DECLARE sName;\n")).toEqual(["6:1", "6:2", "6:9", "6:19"]);
			// A region with none in it, and a script that is no class.
			expect(await places("/* region Rows;\n:DECLARE nRows;\n/* endregion;\n:RETURN nRows;\n")).toEqual([]);
		} finally {
			(shared as any).request = request;
			Object.assign(shared, { ensureModel, scratchTree, onClassRename });
			server.stop();
		}
	});

	test("a script not yet saved is the server's to read; a model that is no document of the user's is not", async () => {
		const sess = new LspSession();
		const sent: { method: string; params: any }[] = [];
		let hello: any;
		(sess.client as any).notify = (method: string, params: any) => void sent.push({ method, params });
		(sess.client as any).request = async (method: string, params: any) => (method === "initialize" ? ((hello = params), { capabilities: {} }) : null);
		const untitled = makeFakeModel(":DECLARE x;", "untitled:Untitled-1");
		const preview = makeFakeModel(":DECLARE y;", "inmemory://model/1");
		sess.track(untitled);
		sess.track(preview);
		await sess.start("/ws");
		const opened = sent.filter((m) => m.method === "textDocument/didOpen").map((m) => m.params.textDocument.uri);
		expect(opened).toEqual([untitled.uri.toString()]);
		expect(untitled.uri.toString()).toBe("untitled:Untitled-1");
		// The server is told at the start that each completion request says what set it off.
		expect(hello.capabilities.textDocument.completion.contextSupport).toBe(true);
		sess.untrack(untitled);
		expect(sent.at(-1)).toEqual({ method: "textDocument/didClose", params: { textDocument: { uri: "untitled:Untitled-1" } } });
		untitled.dispose();
		preview.dispose();
	});
});

describe("The code editor's keys are Sublime Text's for editing (ADR 0034)", () => {
	type Rule = { keybinding: number; command: string; when?: string };
	const CODES = { KeyD: 34, KeyG: 37, KeyJ: 40, KeyK: 41, KeyL: 42, KeyM: 43, KeyU: 51, UpArrow: 16, DownArrow: 18, Delete: 20, Backspace: 1, Digit0: 21, F3: 61, F5: 63, F9: 67, Slash: 90 };
	const CTRL = 2048;
	const SHIFT = 1024;
	const ALT = 512;
	const WIN = 256;
	const chord = (first: number, second: number) => (first | ((second & 0xffff) << 16)) >>> 0;

	/** The rules `setEditorKeys` gives the editor, on a system named as the browser names it. */
	async function rulesOn(platform: string, taken?: (keybinding: number, command: string) => boolean, more: Rule[] = []): Promise<Rule[]> {
		const { monaco, setEditorKeys } = await import("../src/view/editor/monaco");
		Object.assign(monaco.KeyMod as any, { CtrlCmd: CTRL, Shift: SHIFT, Alt: ALT, WinCtrl: WIN, chord });
		Object.assign(monaco.KeyCode as any, CODES);
		const editorApi = monaco.editor as any;
		const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
		let given: Rule[] = [];
		editorApi.addKeybindingRules = (rules: Rule[]) => ((given = rules), { dispose() {} });
		Object.defineProperty(globalThis, "navigator", { value: { platform }, configurable: true });
		try {
			setEditorKeys(taken, more);
		} finally {
			if (real) Object.defineProperty(globalThis, "navigator", real);
			delete editorApi.addKeybindingRules;
		}
		return given;
	}
	const bound = (rules: Rule[], key: number) => rules.filter((r) => r.keybinding === key && !r.command.startsWith("-")).map((r) => r.command);
	const freed = (rules: Rule[], key: number) => rules.filter((r) => r.keybinding === key && r.command.startsWith("-")).map((r) => r.command.slice(1));

	test("on Windows and Linux: each of Sublime Text's keys runs its command, and the command the key had is let go", async () => {
		const rules = await rulesOn("Linux x86_64");
		expect(bound(rules, CTRL | SHIFT | CODES.KeyD)).toEqual(["editor.action.duplicateSelection"]);
		expect(bound(rules, CTRL | CODES.KeyJ)).toEqual(["editor.action.joinLines"]);
		expect(bound(rules, CTRL | SHIFT | CODES.UpArrow)).toEqual(["editor.action.moveLinesUpAction"]);
		expect(freed(rules, CTRL | SHIFT | CODES.UpArrow)).toEqual(["editor.action.insertCursorAbove"]);
		expect(bound(rules, CTRL | SHIFT | CODES.DownArrow)).toEqual(["editor.action.moveLinesDownAction"]);
		expect(bound(rules, CODES.F9)).toEqual(["editor.action.sortLinesAscending"]);
		expect(bound(rules, CTRL | SHIFT | CODES.Backspace)).toEqual(["deleteAllLeft"]);
		expect(bound(rules, CTRL | SHIFT | CODES.Delete)).toEqual(["deleteAllRight"]);
		expect(bound(rules, chord(CTRL | CODES.KeyK, CTRL | CODES.KeyK))).toEqual(["deleteAllRight"]);
		expect(bound(rules, chord(CTRL | CODES.KeyK, CTRL | CODES.KeyU))).toEqual(["editor.action.transformToUppercase"]);
		expect(freed(rules, chord(CTRL | CODES.KeyK, CTRL | CODES.KeyU))).toEqual(["editor.action.removeCommentLine"]);
		expect(bound(rules, chord(CTRL | CODES.KeyK, CTRL | CODES.KeyL))).toEqual(["editor.action.transformToLowercase"]);
		expect(freed(rules, chord(CTRL | CODES.KeyK, CTRL | CODES.KeyL))).toEqual(["editor.toggleFold"]);
		expect(bound(rules, CTRL | SHIFT | CODES.KeyL)).toEqual(["editor.action.insertCursorAtEndOfEachLineSelected"]);
		expect(freed(rules, CTRL | SHIFT | CODES.KeyL)).toEqual(["editor.action.selectHighlights"]);
		expect(bound(rules, ALT | CODES.F3)).toEqual(["editor.action.selectHighlights"]);
		expect(bound(rules, chord(CTRL | CODES.KeyK, CTRL | CODES.Digit0))).toEqual(["editor.unfoldAll"]);
		expect(freed(rules, chord(CTRL | CODES.KeyK, CTRL | CODES.Digit0))).toEqual(["editor.foldAll"]);
		expect(bound(rules, CTRL | SHIFT | CODES.Slash)).toEqual(["editor.action.blockComment"]);
		// The bracket keys: Ctrl+M no longer turns Tab off.
		expect(bound(rules, CTRL | CODES.KeyM)).toEqual(["editor.action.jumpToBracket"]);
		expect(freed(rules, CTRL | CODES.KeyM)).toEqual(["editor.action.toggleTabFocusMode"]);
		expect(bound(rules, CTRL | SHIFT | CODES.KeyM)).toEqual(["editor.action.selectToBracket"]);
	});

	test("every key runs one command, in the editor's text only, and a command that changes text not where text may not be changed", async () => {
		for (const platform of ["Win32", "MacIntel"]) {
			const rules = await rulesOn(platform);
			const adds = rules.filter((r) => !r.command.startsWith("-"));
			expect(adds.length).toBeGreaterThan(12);
			expect(new Set(adds.map((r) => r.keybinding)).size).toBe(adds.length);
			for (const rule of adds) expect(rule.when?.startsWith("editorTextFocus")).toBe(true);
			const changes = adds.filter((r) => /duplicate|joinLines|moveLines|sortLines|deleteAll|transformTo|blockComment/.test(r.command));
			expect(changes.length).toBeGreaterThan(8);
			for (const rule of changes) expect(rule.when).toBe("editorTextFocus && !editorReadonly");
			// A command is let go from a key before the key is given: the order the editor reads them in.
			for (const rule of rules.filter((r) => r.command.startsWith("-"))) {
				const at = rules.indexOf(rule);
				expect(rules.findIndex((r) => r.keybinding === rule.keybinding && !r.command.startsWith("-"))).toBeGreaterThan(at);
			}
		}
	});

	test("a key the user changed is left out, what it had before stays let go, and the user's rules come last (ADR 0039)", async () => {
		const upper = chord(CTRL | CODES.KeyK, CTRL | CODES.KeyU);
		const mine: Rule[] = [{ keybinding: CTRL | ALT | CODES.KeyJ, command: "editor.action.joinLines", when: "editorTextFocus && !editorReadonly" }];
		// "Join lines" moved off Ctrl+J, and "Upper case" cleared: the editor passes over a rule that takes a command
		// off a key it did not come with, so these are not put in at all.
		const taken = (keybinding: number, command: string) => (keybinding === (CTRL | CODES.KeyJ) && command === "editor.action.joinLines") || keybinding === upper;
		const rules = await rulesOn("Linux x86_64", taken, mine);
		expect(bound(rules, CTRL | CODES.KeyJ)).toEqual([]);
		expect(bound(rules, upper)).toEqual([]);
		// The key does nothing now, and not what the editor had on it before Sublime Text's command.
		expect(freed(rules, upper)).toEqual(["editor.action.removeCommentLine"]);
		// The others are as they were, and the user's own rule is the last of all.
		expect(bound(rules, CTRL | SHIFT | CODES.KeyD)).toEqual(["editor.action.duplicateSelection"]);
		expect(bound(rules, chord(CTRL | CODES.KeyK, CTRL | CODES.KeyL))).toEqual(["editor.action.transformToLowercase"]);
		expect(rules.at(-1)).toEqual(mine[0]!);
		const all = await rulesOn("Linux x86_64");
		expect(rules.length).toBe(all.length - 2 + 1);
	});

	test("the keys are put in afresh each time: the set before is taken out first", async () => {
		const { monaco, setEditorKeys } = await import("../src/view/editor/monaco");
		const editorApi = monaco.editor as any;
		const steps: string[] = [];
		let sets = 0;
		editorApi.addKeybindingRules = () => {
			const mine = ++sets;
			steps.push(`in ${mine}`);
			return { dispose: () => steps.push(`out ${mine}`) };
		};
		try {
			setEditorKeys();
			setEditorKeys();
			setEditorKeys();
		} finally {
			delete editorApi.addKeybindingRules;
		}
		// Each set is taken out before the next goes in: left in, a key the user changed would still run its old command.
		expect(steps).toEqual(["in 1", "out 1", "in 2", "out 2", "in 3"]);
	});

	test("on a Mac the keys are Sublime Text's for a Mac", async () => {
		const rules = await rulesOn("MacIntel");
		// Cmd (the editor's CtrlCmd) where the others have Ctrl.
		expect(bound(rules, CTRL | SHIFT | CODES.KeyD)).toEqual(["editor.action.duplicateSelection"]);
		// A line is moved with Ctrl+Cmd and an arrow: Cmd+Shift with one selects to the start or end of the file.
		expect(bound(rules, WIN | CTRL | CODES.UpArrow)).toEqual(["editor.action.moveLinesUpAction"]);
		expect(bound(rules, CTRL | SHIFT | CODES.UpArrow)).toEqual([]);
		expect(bound(rules, CODES.F5)).toEqual(["editor.action.sortLinesAscending"]);
		expect(bound(rules, CODES.F9)).toEqual([]);
		expect(bound(rules, WIN | CTRL | CODES.KeyG)).toEqual(["editor.action.selectHighlights"]);
		// The editor has its own keys there for deleting to either end of the line.
		expect(bound(rules, CTRL | SHIFT | CODES.Backspace)).toEqual([]);
		// The bracket keys are on Ctrl itself, and "Tab moves focus" is let go of the one it was on there.
		expect(bound(rules, WIN | CODES.KeyM)).toEqual(["editor.action.jumpToBracket"]);
		expect(freed(rules, WIN | CODES.KeyM)).toEqual([]);
		expect(bound(rules, WIN | SHIFT | CODES.KeyM)).toEqual(["editor.action.selectToBracket"]);
		expect(freed(rules, WIN | SHIFT | CODES.KeyM)).toEqual(["editor.action.toggleTabFocusMode"]);
	});
});

describe("Format on save takes the changed lines from a format of the whole document (formatRangesAsDocument)", () => {
	const OLD = [":PROCEDURE one;", "x:=sqlexecute(a) ;", ":RETURN x;", ":ENDPROC;", ":PROCEDURE two;", "y:=1 ;", ":ENDPROC;"];
	const NEW = [":PROCEDURE one;", "\tx := SQLExecute(a);", "", "\t:RETURN x;", ":ENDPROC;", "", ":PROCEDURE two;", "\ty := 1;", ":ENDPROC;"];

	/** A session whose server formats any document to `formatted`, as one edit over the whole of it. */
	async function sessionThatFormats(formatted: string[] | null) {
		const sess = new LspSession();
		const asked: { method: string; params: any }[] = [];
		(sess.client as any).notify = () => {};
		(sess.client as any).request = async (method: string, params: any) => {
			asked.push({ method, params });
			if (method === "initialize") return { capabilities: {} };
			if (method !== "textDocument/formatting" || !formatted) return null;
			return [{ range: { start: { line: 0, character: 0 }, end: { line: 9999, character: 0 } }, newText: formatted.join("\n") }];
		};
		await sess.start("/ws");
		return { sess, asked };
	}
	const modelOf = (lines: string[], name: string, eol = "\n") => {
		const model = makeFakeModel(lines.join(eol), `file:///ws/${name}.ssl`, eol);
		model.getLinesContent = () => model.getValue().split(eol);
		return model;
	};
	const OPTIONS = { tabSize: 4, insertSpaces: false } as any;

	test("the lines asked for become the formatter's; the rest of the document is not touched", async () => {
		for (const eol of ["\n", "\r\n"]) {
			const { sess, asked } = await sessionThatFormats(NEW);
			const model = modelOf(OLD, `whole-${eol.length}`, eol);
			const edits = (await sess.formatRangesAsDocument(model, [[0, 3]], OPTIONS))!;
			// The document itself is formatted, not a range of it.
			expect(asked.at(-1)!.method).toBe("textDocument/formatting");
			expect(asked.at(-1)!.params.textDocument.uri).toBe(model.uri.toString());
			// Nothing reaches the second procedure, and a line that is kept is changed within itself.
			expect(edits.every((e) => e.range.endLineNumber <= 5)).toBe(true);
			expect(edits.length).toBeGreaterThan(1);
			expect(model.applyEdits(edits)).toBe([":PROCEDURE one;", "\tx := SQLExecute(a);", "", "\t:RETURN x;", ":ENDPROC;", "", ":PROCEDURE two;", "y:=1 ;", ":ENDPROC;"].join(eol));
			model.dispose();
		}
	});

	test("a document the formatter leaves alone, or does not answer for, gives no edits", async () => {
		const same = await sessionThatFormats(OLD);
		const model = modelOf(OLD, "same");
		expect(await same.sess.formatRangesAsDocument(model, [[0, 6]], OPTIONS)).toEqual([]);
		const silent = await sessionThatFormats(null);
		expect(await silent.sess.formatRangesAsDocument(model, [[0, 6]], OPTIONS)).toEqual([]);
		model.dispose();
	});

	test("lines the formatter has none of any more go with their line break, wherever they stand", async () => {
		// Blank lines beyond the one the formatter keeps, in the middle of the text and at its end.
		const middle = modelOf(["a := 1;", "", "", "b := 2;"], "gone-middle");
		const { sess } = await sessionThatFormats(["a := 1;", "", "b := 2;"]);
		expect(middle.applyEdits((await sess.formatRangesAsDocument(middle, [[1, 2]], OPTIONS))!)).toBe("a := 1;\n\nb := 2;");
		middle.dispose();
		const end = modelOf(["a := 1;", "", ""], "gone-end");
		const trimmed = await sessionThatFormats(["a := 1;"]);
		expect(end.applyEdits((await trimmed.sess.formatRangesAsDocument(end, [[1, 2]], OPTIONS))!)).toBe("a := 1;");
		end.dispose();
	});
});

describe("A data source shown as SQL is still the server's to read (ADR 0038)", () => {
	test("it is told of as before, under its own name; an SQL file is not, nor a data source in any other mode", async () => {
		const sess = new LspSession();
		const sent: { method: string; params: any }[] = [];
		(sess.client as any).notify = (method: string, params: any) => void sent.push({ method, params });
		(sess.client as any).request = async (method: string) => (method === "initialize" ? { capabilities: {} } : null);
		const inMode = (uri: string, language: string) => {
			const model = makeFakeModel("SELECT 1", uri);
			model.getLanguageId = () => language;
			return model;
		};
		const dataSource = inMode("file:///ws/src/Orders/OpenSamples.ds", "sql");
		const asText = inMode("file:///ws/src/Orders/Other.ds.txt", "mysql");
		const query = inMode("file:///ws/schema/query.sql", "sql");
		const otherMode = inMode("file:///ws/src/Orders/Odd.ds", "javascript");
		const script = inMode("file:///ws/src/Orders/Save.ssl", "ssl");
		expect([dataSource, asText, query, otherMode, script].map((model) => sess.reads(model))).toEqual([true, true, false, false, true]);
		for (const model of [dataSource, asText, query, otherMode, script]) sess.track(model);
		await sess.start("/ws");
		const opened = sent.filter((m) => m.method === "textDocument/didOpen").map((m) => [m.params.textDocument.uri.split("/").pop(), m.params.textDocument.languageId]);
		// The server is given each as SSL by language id: it tells what a data source is by the file itself.
		expect(opened.sort()).toEqual([["OpenSamples.ds", "ssl"], ["Other.ds.txt", "ssl"], ["Save.ssl", "ssl"]]);
		for (const model of [dataSource, asText, query, otherMode, script]) model.dispose();
	});

	test("onReady tells its listeners each time the server has started, until they leave", async () => {
		const sess = new LspSession();
		(sess.client as any).notify = () => {};
		(sess.client as any).request = async (method: string) => (method === "initialize" ? { capabilities: {} } : null);
		let told = 0;
		const leave = sess.onReady(() => void told++);
		await sess.start("/ws");
		await sess.start("/ws");
		expect(told).toBe(2);
		leave();
		await sess.start("/ws");
		expect(told).toBe(2);
	});
});

// The server itself: what the notice above rests on.
const pinned = pinnedServer();

describe.skipIf(!pinned)(`starlims-lsp ${LSP_PIN}: a rename to a name it will not take is refused with a reason`, () => {
	const lsp = pinned ? formatter(pinned) : null;
	afterAll(() => lsp?.stop());
	const SCRIPT = [":PROCEDURE AddDays;", ":PARAMETERS dStart, nCount;", ":DECLARE dResult;", "dResult := dStart + nCount;", ":RETURN dResult;", ":ENDPROC;", ""].join("\n");
	const onResult = { line: 3, character: 2 };

	test("refusal with reason for a keyword, a built-in name and what is no name; edits for a name it takes", async () => {
		for (const name of ["IF", "Len", "NIL", "my-var", "1 bad name"]) {
			await expect(lsp!.rename(SCRIPT, onResult, name)).rejects.toThrow(`cannot rename: '${name}' is not a name rename gives`);
		}
		const made = await lsp!.rename(SCRIPT, onResult, "dOut");
		const edits = Object.values(made?.changes ?? {}).flat() as { newText: string }[];
		expect(edits.length).toBe(3);
		expect(edits.every((edit) => edit.newText === "dOut")).toBe(true);
	});
});

// What a developer sees of the server while writing SSL: each feature asked of the editor's own provider, and answered
// by the server itself. With any one of them switched off, every test still passed (found 2026-12-16): these are what
// test/breaks.ts breaks.
describe.skipIf(!pinned)(`the editor's SSL features, as starlims-lsp ${LSP_PIN} answers them`, () => {
	const lsp = pinned ? formatter(pinned) : null;
	const uri = "file:///ws/features.ssl";
	const SCRIPT = [
		":PROCEDURE AddTwo;",
		":PARAMETERS nFirst, nSecond;",
		"",
		"	:RETURN nFirst + nSecond;",
		":ENDPROC;",
		"",
		":PROCEDURE Main;",
		"	:DECLARE nSum, bBoth;",
		"",
		'	nSum := DoProc("AddTwo", {1, 2});',
		"	bBoth := nSum > 1 AND nSum < 9;",
		"",
		'	:RETURN SubStr("abc", nSum, 2);',
		":ENDPROC;",
		"",
	].join("\n");
	const providers: Record<string, any> = {};
	const opened: string[] = [];
	const said: string[] = [];
	let model: any;
	let version = 1;
	let undo = () => {};

	/** Where a text stands in the script, as the editor counts: its line, and the column `into` it. */
	const at = (text: string, into = 1) => {
		const lines = SCRIPT.split("\n");
		const line = lines.findIndex((each) => each.includes(text));
		return { lineNumber: line + 1, column: lines[line]!.indexOf(text) + 1 + into };
	};
	const spot = (range: any) => `${range.startLineNumber}:${range.startColumn}-${range.endColumn}`;

	beforeAll(async () => {
		const { registerProviders, session: shared } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		const languages = monaco.languages as any;
		const names = ["Hover", "SignatureHelp", "Definition", "Reference", "FoldingRange", "InlayHints", "CodeAction", "DocumentHighlight", "SelectionRange", "Rename"];
		const registered = names.map((name) => [`register${name}Provider`, languages[`register${name}Provider`]] as const);
		for (const name of names) languages[`register${name}Provider`] = (language: string, given: any) => (language === "ssl" && (providers[name] = given), { dispose() {} });
		registerProviders((text) => said.push(text));
		for (const [name, was] of registered) languages[name] = was;

		const { request, ensureModel, capabilities } = shared;
		shared.capabilities = await lsp!.capabilities();
		(shared as any).request = (method: string, params: object) => lsp!.ask(method, params);
		shared.ensureModel = async (path) => (opened.push(path), model);
		undo = () => Object.assign(shared, { request, ensureModel, capabilities });
		model = makeFakeModel(SCRIPT, uri);
		model.getVersionId = () => version;
		await lsp!.open(uri, SCRIPT);
	});
	afterAll(() => {
		undo();
		model?.dispose();
		lsp?.stop();
	});

	test("hover says what a built-in function does, over its name", async () => {
		const overName = at("SubStr", 2);
		const hover = await providers.Hover.provideHover(model, overName);
		expect(hover.contents[0].value).toContain("SubStr(sSource, [nStartPos], [nLength])");
		expect(hover.contents[0].value).toContain("Extracts part of a string");
		expect(await providers.Hover.provideHover(model, { lineNumber: 3, column: 1 })).toBeNull();
	});

	test("signature help names the arguments, and which one is being typed", async () => {
		expect(providers.SignatureHelp.signatureHelpTriggerCharacters).toEqual(["(", ","]);
		const help = async (text: string, into: number) => (await providers.SignatureHelp.provideSignatureHelp(model, at(text, into)))?.value;
		const second = await help('"abc", nSum', 7);
		expect(second.signatures[0].label).toStartWith("SubStr(sSource, [nStartPos], [nLength])");
		expect(second.signatures[0].parameters.map((p: any) => p.label)).toEqual(["sSource", "nStartPos", "nLength"]);
		expect(second.activeParameter).toBe(1);
		expect((await help('"abc", nSum', 0)).activeParameter).toBe(0);
	});

	test("inlay hints name the arguments of a call, the project's own procedures too", async () => {
		const { hints } = await providers.InlayHints.provideInlayHints(model, new MockRange(1, 1, 15, 1));
		expect(hints.map((h: any) => `${h.position.lineNumber}:${h.position.column} ${h.label}`)).toEqual([
			"10:17 sProcedureName:",
			"10:27 aArguments:",
			"10:28 nFirst:",
			"10:31 nSecond:",
			"13:17 sSource:",
			"13:24 nStartPos:",
			"13:30 nLength:",
		]);
	});

	test("a call goes to its procedure, and the procedure finds its calls", async () => {
		opened.length = 0;
		const [definition] = await providers.Definition.provideDefinition(model, at('"AddTwo"', 2));
		expect([definition.uri.toString(), spot(definition.range)]).toEqual([uri, "1:12-18"]);
		// The file is read before the editor goes there: without that a closed one could not be shown.
		expect(opened).toEqual([uri]);
		const uses = async (includeDeclaration: boolean) => (await providers.Reference.provideReferences(model, at("AddTwo", 2), { includeDeclaration })).map((l: any) => spot(l.range));
		expect(await uses(true)).toEqual(["1:12-18", "10:18-24"]);
		expect(await uses(false)).toEqual(["10:18-24"]);
	});

	test("a procedure nobody calls has no references, not its own name for one", async () => {
		const uses = (includeDeclaration: boolean) => providers.Reference.provideReferences(model, at("Main", 2), { includeDeclaration });
		expect(await uses(true)).toEqual([]);
		expect(await uses(false)).toEqual([]);
	});

	test("in another file too, a call goes to the name of its procedure, where the callers are found from", async () => {
		const { session: shared } = await import("../src/view/lsp/session");
		const texts = {
			Add: ":PROCEDURE First;\n	:RETURN 1;\n:ENDPROC;\n\n:PROCEDURE AddDays;\n	:RETURN 2;\n:ENDPROC;\n",
			Use: ':PROCEDURE Use;\n	:RETURN ExecFunction("Dates.Add.AddDays");\n:ENDPROC;\n',
		};
		// On disk, which is where the server finds a script that another one calls.
		const folder = mkdtempSync(join(tmpdir(), "ssl-follow-"));
		for (const [name, text] of Object.entries(texts)) writeFileSync(join(folder, `${name}.ssl`), text);
		const own = formatter(pinned!, undefined, pathToFileURL(folder).href);
		const { request, ensureModel } = shared;
		const models = Object.entries(texts).map(([name, text]) => makeFakeModel(text, pathToFileURL(join(folder, `${name}.ssl`)).href));
		const named = (of: string) => models.find((each) => each.uri.toString().endsWith(`/${of.split("/").at(-1)}`));
		try {
			for (const each of models) await own.open(each.uri.toString(), each.getValue());
			while ((await own.ask("ssl/callGraph", {})).indexing) await Bun.sleep(10);
			(shared as any).request = own.ask;
			shared.ensureModel = async (path) => named(path);
			const [found] = await providers.Definition.provideDefinition(named("Use.ssl"), { lineNumber: 2, column: 35 });
			expect([named(found.uri.toString()), spot(found.range)]).toEqual([models[0], "5:12-19"]);
			const there = { lineNumber: found.range.startLineNumber, column: found.range.startColumn };
			const callers = await providers.Reference.provideReferences(models[0], there, { includeDeclaration: false });
			expect(callers.map((l: any) => [named(l.uri.toString()), l.range.startLineNumber])).toEqual([[models[1], 2]]);
		} finally {
			Object.assign(shared, { request, ensureModel });
			own.stop();
			for (const each of models) each.dispose();
			rmSync(folder, { recursive: true, force: true });
		}
	});

	/**
	 * What `scriptCalls` says of the first of these files, by the real server over a project that has them all. `meant`: what
	 * `scratchCalls` says of the same text for that file, and `absent` for one that is not there.
	 */
	const callsOfFirst = async (texts: Record<string, string>) => {
		const { session: shared } = await import("../src/view/lsp/session");
		const { monaco } = await import("../src/view/editor/monaco");
		const root = mkdtempSync(join(tmpdir(), "ssl-calls-"));
		for (const [name, text] of Object.entries(texts)) {
			mkdirSync(join(root, dirname(name)), { recursive: true });
			writeFileSync(join(root, name), text);
		}
		const own = formatter(pinned!, {}, pathToFileURL(root).href);
		const { ready, client, scratchFolder } = shared as any;
		try {
			while ((await own.ask("ssl/callGraph", {})).indexing) await Bun.sleep(10);
			Object.assign(shared, { ready: async () => {}, client: { request: own.ask, notify: own.tell }, scratchFolder: () => root });
			const [first, text] = Object.entries(texts)[0]!;
			const uri = pathToFileURL(join(root, first)).href;
			await own.open(uri, text);
			const { procedures, edges } = (await shared.scriptCalls(uri))!;
			// The path in the editor's own form, as it is in the server's places too: on Windows the system has another one.
			const placeFor = (file: string) => monaco.Uri.parse(pathToFileURL(join(root, file)).href).fsPath;
			const callsFor = async (file: string) => (await shared.scratchCalls(text, placeFor(file))).map(({ line, ...edge }) => edge);
			const [meant, absent] = [await callsFor(first), await callsFor("Later/Melt.ssl")];
			return { procedures, edges, meant, absent, places: edges.map((e) => [`${e.from}: ${e.target}`, [e.resolved, ...(e.to ? [e.to.script.split("/").slice(-2).join("/"), ...("procedure" in e.to ? [e.to.procedure] : [])] : [])]] as const) };
		} finally {
			Object.assign(shared, { ready, client, scratchFolder });
			own.stop();
			rmSync(root, { recursive: true, force: true });
		}
	};
	const readIt = ":PROCEDURE Read;\n	:RETURN 1;\n:ENDPROC;\n";
	test("each call of a script has the file that it goes to, and the procedure there, whatever the code writes", async () => {
		const { procedures, places, edges, meant, absent } = await callsOfFirst({
			"Snow/Melt.ssl": [
				":PROCEDURE Report;",
				"	:DECLARE oGauge, nSum;",
				'	oGauge := CreateUdObject("Rain.Days.Gauge");',
				"	nSum := oGauge:Read() + oGauge:Base();",
				'	nSum := nSum + DoProc("OF") + ExecFunction("Höhe.Pillow.read") + ExecFunction("Höhe.Pillow");',
				'	:RETURN nSum + ExecFunction("Höhe.Pillow.Late");',
				":ENDPROC;",
				"",
				":PROCEDURE Of;",
				'	:RETURN RunDS("Snow.DayList");',
				":ENDPROC;",
				"",
			].join("\n"),
			"Snow/DayList.ds": "SELECT DAY FROM SNOW_DAY\n",
			"Rain.Days/Gauge.ssl": `:CLASS Gauge;\n:INHERIT Snow.Device;\n\n${readIt}`,
			"Snow/Device.ssl": `:CLASS Device;\n\n${readIt.replace("Read", "Base")}`,
			"Höhe/Pillow.ssl": readIt,
		});
		expect(procedures).toEqual([{ name: "Report", line: 1 }, { name: "Of", line: 9 }]);
		expect(places).toHaveLength(8);
		expect(Object.fromEntries(places)).toEqual({
			"Report: Rain.Days.Gauge": [true, "Rain.Days/Gauge.ssl"],
			"Report: oGauge:Read": [true, "Rain.Days/Gauge.ssl", "Read"],
			"Report: oGauge:Base": [true, "Snow/Device.ssl", "Base"],
			"Report: OF": [true, "Snow/Melt.ssl", "Of"],
			"Report: Höhe.Pillow.read": [true, "Höhe/Pillow.ssl", "Read"],
			"Report: Höhe.Pillow": [true, "Höhe/Pillow.ssl"],
			"Report: Höhe.Pillow.Late": [false],
			"Of: Snow.DayList": [true, "Snow/DayList.ds"],
		});
		// A text that is in no file yet has the same calls, by the same places: also where a call stays in the script itself.
		expect(meant).toEqual(edges);
		expect(absent).toEqual(edges.map((e) => (e.to?.script.endsWith("Snow/Melt.ssl") ? { ...e, to: { ...e.to, script: e.to.script.replace("Snow/Melt.ssl", "Later/Melt.ssl") } } : e)));
	});
	test("of a data source and a class that two categories have, a call names the one that the code writes", async () => {
		const { callsIn } = await import("../src/view/plan/assist");
		const gauge = `:CLASS Gauge;\n\n${readIt}`;
		const { edges, places } = await callsOfFirst({
			"Rivers/Report.ssl": [":PROCEDURE SumUp;", "	:DECLARE oGauge;", '	oGauge := CreateUdObject("Snow.Gauge");', '	:RETURN oGauge:Read() + RunDS("Wells.DayList") + ExecFunction("Snow.Depth.Read");', ":ENDPROC;", ""].join("\n"),
			"Rain/DayList.ds": "SELECT DAY FROM RAIN_DAY\n",
			"Wells/DayList.ds": "SELECT DAY FROM WELL_DAY\n",
			"Rain/Gauge.ssl": gauge,
			"Snow/Gauge.ssl": gauge,
			"Rain/Depth.ssl": readIt,
			"Snow/Depth.ssl": readIt,
		});
		// The server looks for both by the last name alone, and gives a call for each that it finds. A procedure it finds by its whole name.
		const found = places.map(([call, [, ...place]]) => `${call} -> ${place.join("#")}`).sort();
		expect(found).toEqual([
			"SumUp: Snow.Depth.Read -> Snow/Depth.ssl#Read",
			"SumUp: Snow.Gauge -> Rain/Gauge.ssl",
			"SumUp: Snow.Gauge -> Snow/Gauge.ssl",
			"SumUp: Wells.DayList -> Rain/DayList.ds",
			"SumUp: Wells.DayList -> Wells/DayList.ds",
			"SumUp: oGauge:Read -> Rain/Gauge.ssl#Read",
			"SumUp: oGauge:Read -> Snow/Gauge.ssl#Read",
		]);
		// Whose method it is the server cannot say: it is one of these two.
		expect([...new Set(callsIn(edges).map((e) => e.called))].sort()).toEqual(["Rain.Gauge.Read", "Snow.Depth.Read", "Snow.Gauge", "Snow.Gauge.Read", "Wells.DayList"]);
	});

	test("each procedure folds", async () => {
		const folds = await providers.FoldingRange.provideFoldingRanges(model);
		expect(folds.map((f: any) => [f.start, f.end])).toEqual([
			[1, 5],
			[7, 14],
		]);
	});

	test("a name is highlighted where it is used, and Smart Select grows from it", async () => {
		const marks = await providers.DocumentHighlight.provideDocumentHighlights(model, at("nSum :=", 1));
		expect(marks.map((m: any) => spot(m.range))).toEqual(["8:11-15", "10:2-6", "11:11-15", "11:24-28", "13:24-28"]);
		const [steps] = await providers.SelectionRange.provideSelectionRanges(model, [at("SubStr", 2)]);
		expect(steps.map((s: any) => spot(s.range)).slice(0, 2)).toEqual(["13:10-16", "13:2-33"]);
	});

	const fixesAtAnd = () => {
		const { lineNumber, column } = at("AND nSum");
		return providers.CodeAction.provideCodeActions(model, new MockRange(lineNumber, column, lineNumber, column), {});
	};

	test("a quick fix is offered for a finding, with the edit that mends it", async () => {
		const { actions } = await fixesAtAnd();
		expect(actions[0].title).toBe("Replace 'AND' with '.AND.'");
		expect(actions[0].isPreferred).toBe(true);
		const taken = await providers.CodeAction.resolveCodeAction(actions[0]);
		expect(taken.edit.edits.map((e: any) => [spot(e.textEdit.range), e.textEdit.text])).toEqual([["11:20-23", ".AND."]]);
	});

	test("a quick fix taken after the text changed is not made, and that is said", async () => {
		const { actions } = await fixesAtAnd();
		version++;
		said.length = 0;
		expect((await providers.CodeAction.resolveCodeAction(actions[0])).edit).toBeUndefined();
		expect(said).toEqual(["The text has changed since “Replace 'AND' with '.AND.'” was offered. Nothing was changed: open the list of fixes again."]);
	});

	test("resolving source.fixAll returns minimal line edits instead of replacing the whole file", async () => {
		const { session: shared } = await import("../src/view/lsp/session");
		const origScratch = shared.scratchFixAll;
		const { s, own } = await realSession();
		try {
			shared.scratchFixAll = s.scratchFixAll.bind(s);
			const { actions } = await providers.CodeAction.provideCodeActions(model, model.getFullModelRange(), { only: "source.fixAll" });
			const fixAll = actions.find((a: any) => a.kind?.startsWith("source.fixAll"));
			expect(fixAll).toBeDefined();
			const taken = await providers.CodeAction.resolveCodeAction(fixAll);
			expect(taken.edit.edits.length).toBeGreaterThan(0);
			for (const each of taken.edit.edits) {
				expect(each.textEdit.range.startLineNumber).toBeGreaterThan(1);
				expect(each.textEdit.range.endLineNumber).toBeLessThan(model.getLineCount());
			}
		} finally {
			shared.scratchFixAll = origScratch;
			own.stop();
		}
	});

	/** A session of its own with the real server behind it, for what is more than one request. */
	const realSession = async (settings: object = {}, folders?: string[]) => {
		const { LspSession } = await import("../src/view/lsp/session");
		const s = new LspSession();
		// The session's own answer to the server's question, which goes with the client that is put aside below.
		const answer = (s as any).client.requestHandlers.get("workspace/configuration");
		const own = formatter(pinned!, settings, "file:///ws", folders && { folders, answer });
		const capabilities = await own.capabilities();
		Object.assign(s as any, { client: { request: own.ask, notify: own.tell }, initialized: Promise.resolve(), readyFlag: true, root: "/ws", capabilities });
		return { s, own };
	};

	test("the server says what its keywords do to a block, and nothing is left open for having asked", async () => {
		const { s, own } = await realSession();
		own.hear((method, params) => method === "textDocument/publishDiagnostics" && (s as any).publish(params));
		const open = new Set<string>();
		const { notify } = s.client as any;
		(s.client as any).notify = (method: string, params: any) => {
			if (method === "textDocument/didOpen") open.add(params.textDocument.uri);
			if (method === "textDocument/didClose") open.delete(params.textDocument.uri);
			return notify(method, params);
		};
		try {
			const words = await s.blockWords();
			// Level with :BEGINCASE stands the :CASE that has to follow it.
			const holds = [":IF", ":ELSE", ":FOR", ":WHILE", ":CASE", ":OTHERWISE", ":TRY", ":CATCH", ":FINALLY", ":PROCEDURE"];
			const not = [":BEGINCASE", ":ENDIF", ":NEXT", ":ENDWHILE", ":EXITCASE", ":ENDCASE", ":ENDTRY", ":ENDPROC", ":RETURN", ":DECLARE", ":PARAMETERS", ":DEFAULT", ":CLASS", ":REGION"];
			expect(holds.filter((word) => !words.hold.has(word))).toEqual([]);
			expect(not.filter((word) => words.hold.has(word))).toEqual([]);
			expect([...words.turn].sort()).toEqual([":CASE", ":CATCH", ":ELSE", ":FINALLY", ":OTHERWISE"]);
			expect([...words.end].sort()).toEqual([":ENDCASE", ":ENDIF", ":ENDINLINECODE", ":ENDPROC", ":ENDREGION", ":ENDTRY", ":ENDWHILE", ":NEXT"]);
			// One for each end: :ERROR and :RESUME, which nothing ends, are not among them.
			expect([...words.begin].sort()).toEqual([":BEGINCASE", ":BEGININLINECODE", ":FOR", ":IF", ":PROCEDURE", ":REGION", ":TRY", ":WHILE"]);
			expect([...open]).toEqual([]);
		} finally {
			own.stop();
		}
	});

	test("keywords of which the checks did not say anything are asked about again, and not taken for harmless", async () => {
		const { s, own } = await realSession();
		own.hear((method, params) => method === "textDocument/publishDiagnostics" && (s as any).publish(params));
		const { analyze } = s;
		let left = 1;
		s.analyze = async (text: string, ...rest: any[]) => (left-- > 0 ? ({ diagnostics: [], timedOut: true } as any) : (analyze as any).call(s, text, ...rest));
		try {
			expect(await s.blockWords().catch((err: Error) => err.message)).toBe("the checks did not answer");
			expect((await s.blockWords()).hold.has(":IF")).toBe(true);
		} finally {
			own.stop();
		}
	});

	test("a server that runs and says nothing of a text is not waited for without end", async () => {
		const { s, own } = await realSession();
		const { request } = (s as any).client;
		(s as any).answersWithin = 20;
		(s as any).client.request = (method: string, params: any) => (method === "textDocument/documentSymbol" ? new Promise(() => {}) : request.call((s as any).client, method, params));
		try {
			const answer = await Promise.race([s.analyze(":RETURN 1;\n"), new Promise((done) => setTimeout(() => done("still waiting"), 1000))]);
			expect(answer).toEqual({ diagnostics: [], symbols: [], timedOut: true });
		} finally {
			own.stop();
		}
	});

	test("a line that ends a block, or goes on with one, is put where the formatter has it, in every example script", async () => {
		const { asCode, levelWith } = await import("../src/shared/blockIndent");
		const { s, own } = await realSession();
		own.hear((method, params) => method === "textDocument/publishDiagnostics" && (s as any).publish(params));
		try {
			const words = await s.blockWords();
			const root = join(import.meta.dir, "../examples");
			const seen = new Map<string, number>();
			const texts = await Promise.all([...new Bun.Glob("**/*.ssl").scanSync(root)].map((file) => Bun.file(join(root, file)).text()));
			// And what the examples have none of: an error handler, which no keyword ends.
			texts.push(":PROCEDURE Old;\nx := 1;\n:ERROR;\nx := 2;\n:RESUME;\n:IF x == 3;\nx := 4;\n:ENDIF;\n:ENDPROC;\n");
			for (const text of texts) {
				const formatted = await own.format(text);
				const lines = formatted.split("\n");
				const lexed = await own.lexical(formatted);
				const code = lines.map((line, at) => {
					const type = new Array<number>(line.length).fill(0);
					for (const { kind, range } of lexed) {
						if (!/comment|string/i.test(kind) || range.start.line > at || range.end.line < at) continue;
						type.fill(/comment/i.test(kind) ? 1 : 2, range.start.line === at ? range.start.character : 0, range.end.line === at ? range.end.character : line.length);
					}
					return asCode(line, type.map((_, i) => i + 1), type);
				});
				const indent = (line: number) => /^\s*/.exec(lines[line - 1]!)![0];
				lines.forEach((line, i) => {
					const word = /^\s*(:\w+)/.exec(code[i]!)?.[1]!;
					if (!words.end.has(word) && !words.turn.has(word)) return;
					const level = levelWith(i + 1, (n) => code[n - 1]!, words);
					expect([line, level && indent(level)]).toEqual([line, indent(i + 1)]);
					seen.set(word, (seen.get(word) ?? 0) + 1);
				});
			}
			expect([":ENDIF", ":ELSE", ":NEXT", ":ENDPROC", ":CATCH", ":ENDTRY"].filter((word) => !seen.has(word))).toEqual([]);
		} finally {
			own.stop();
		}
	});

	test("[REQ-10] a block pasted with its indentation stands as the formatter has it, whichever lines were copied and however far in they stood", async () => {
		const { asCode, blockAt, indentBelow, indentOf, levelWith, roleOf } = await import("../src/shared/blockIndent");
		const { s, own } = await realSession();
		own.hear((method, params) => method === "textDocument/publishDiagnostics" && (s as any).publish(params));
		try {
			const words = await s.blockWords();
			const root = join(import.meta.dir, "../examples");
			const texts = await Promise.all([...new Bun.Glob("**/*.ssl").scanSync(root)].map((file) => Bun.file(join(root, file)).text()));
			const tabs = { insertSpaces: false, tabSize: 4 };
			let [blocks, places] = [0, 0];
			const wrong: string[] = [];
			for (const text of texts) {
				const formatted = await own.format(text);
				const lines = formatted.split("\n");
				const lexed = await own.lexical(formatted);
				const code = lines.map((line, at) => {
					const type = new Array<number>(line.length).fill(0);
					for (const { kind, range } of lexed) {
						if (!/comment|string/i.test(kind) || range.start.line > at || range.end.line < at) continue;
						type.fill(/comment/i.test(kind) ? 1 : 2, range.start.line === at ? range.start.character : 0, range.end.line === at ? range.end.character : line.length);
					}
					return asCode(line, type.map((_, i) => i + 1), type);
				});
				const read = (n: number) => code[n - 1] ?? null;
				const roles = lines.map((_, i) => roleOf(i + 1, read, words));
				const begins = (i: number) => Boolean(code[i]?.trim()) && (i === 0 || !code.slice(0, i).some((c, n) => c.trim() && roles[n]!.goesOn && code.slice(n + 1, i).every((between) => !between.trim())));
				lines.forEach((line, i) => {
					if (!begins(i)) return;
					// The place: level with what is above, and one level out for what ends a block there.
					const block = roles[i]!.out ? levelWith(i + 1, read, words) : null;
					const put = block !== null ? indentOf(lines[block - 1]!) : indentBelow(i + 1, (n) => lines[n - 1]!, read, words, "\t", (n) => Boolean(lines[n - 1]!.trim()) && !code[n - 1]!.trim());
					places++;
					if (put !== null && put !== indentOf(line)) wrong.push(`below: ${lines.slice(Math.max(0, i - 3), i + 1).join("\n")}`);
					for (const length of [1, 2, 3, 5, 9]) {
						const part = lines.slice(i, i + length);
						if (part.length < length || (part.length > 1 && !part.slice(1).some((each) => each.trim()))) continue;
						for (const moved of [0, 2]) {
							const copied = [part[0]!.trimStart(), ...part.slice(1).map((each) => (each.trim() ? "\t".repeat(moved) + each : each))].join("\n");
							blocks++;
							if (blockAt(copied, indentOf(line), tabs, (n) => roles[i + n]!) !== part.map((each) => (each.trim() ? each : "")).join("\n")) wrong.push(`${moved}:\n${copied}`);
						}
					}
				});
			}
			expect([blocks > 5000, places > 500]).toEqual([true, true]);
			// Nothing ends :ERROR, so the :ENDPROC that follows takes two levels at once; and the text of a region is no code.
			expect(wrong.filter((each) => !/^\d:\n:RETURN "";\n\t*:ENDPROC;|\n\t*:ENDREGION;(?:\n|$)/.test(each))).toEqual([]);
		} finally {
			own.stop();
		}
	});

	test("Fix All goes on until nothing is left that it can mend", async () => {
		const { s, own } = await realSession();
		try {
			const text = ":PROCEDURE Run;\n:RETURN Helper(Helper(1));\n:ENDPROC;\n\n:PROCEDURE Helper;\n:PARAMETERS nValue;\n:RETURN nValue;\n:ENDPROC;\n";
			const once = await own.ask("textDocument/codeAction", { textDocument: { uri: (await own.open("file:///ws/Once.ssl", text), "file:///ws/Once.ssl") }, range: { start: { line: 0, character: 0 }, end: { line: 8, character: 0 } }, context: { diagnostics: [], only: ["source.fixAll"] } });
			// Overlapping nested direct calls: the server fixes one layer per pass. When it fixes both at once, this test needs another text.
			expect(applyTextEdits(text, once[0].edit.changes["file:///ws/Once.ssl"])).not.toContain('DoProc("Helper", {DoProc("Helper", {1})})');
			expect(await s.scratchFixAll(text)).toEqual({ text: text.replace("Helper(Helper(1))", 'DoProc("Helper", {DoProc("Helper", {1})})'), fixedCount: 2 });
		} finally {
			own.stop();
		}
	});

	test("a file is formatted in the style of its own folder, whichever folder the active file is in", async () => {
		const { s, own } = await realSession({}, ["file:///ws/one", "file:///ws/two"]);
		try {
			s.setRoot("/ws/one");
			// The active file is in the second folder, and only the first asks for unused variables.
			s.sslSettings = () => ({ format: { indentStyle: "space", indentSize: 2 } });
			s.sslSettingsForUri = (of) => (of?.includes("/ws/two") ? s.sslSettings() : { format: { indentStyle: "tab" }, diagnostics: { unusedVariables: true } });
			s.configure();
			const text = ":PROCEDURE Run;\n:RETURN 1;\n:ENDPROC;\n";
			for (const folder of ["one", "two"]) await own.open(`file:///ws/${folder}/Run.ssl`, text);
			const indent = async (folder: string) => {
				const edits = await s.request("textDocument/formatting", { textDocument: { uri: `file:///ws/${folder}/Run.ssl` }, options: { tabSize: 4, insertSpaces: false } });
				return /\n(\s*):RETURN/.exec(applyTextEdits(text, edits ?? []))![1];
			};
			// The server asks for each folder's own, and has the answer a moment later.
			for (let i = 0; i < 100 && (await indent("two")) !== "  "; i++) await Bun.sleep(20);
			// All at once, as Save All does it, and text that is in no editor (Copy for Designer).
			expect(await Promise.all([indent("one"), indent("two"), indent("one"), indent("two")])).toEqual(["\t", "  ", "\t", "  "]);
			expect(await s.formatText(text, { tabSize: 4, insertSpaces: false }, "Run.ssl", "/ws/two")).toContain("\n  :RETURN");
			expect(await s.formatText(text, { tabSize: 4, insertSpaces: false }, "Run.ssl", "/ws/one")).toContain("\n\t:RETURN");

			// The checks go by the folder too, and nothing of the first folder's holds in the second.
			const found = new Map<string, string[]>();
			own.hear((method, params) => method === "textDocument/publishDiagnostics" && found.set(params.uri, params.diagnostics.map((d: any) => d.code)));
			const unused = text.replace(":RETURN", ":DECLARE nSpare;\n:RETURN");
			for (const folder of ["one", "two"]) await own.open(`file:///ws/${folder}/Two.ssl`, unused);
			for (let i = 0; i < 100 && found.size < 2; i++) await Bun.sleep(20);
			expect(["one", "two"].map((folder) => found.get(`file:///ws/${folder}/Two.ssl`))).toEqual([["unused_variable"], []]);
		} finally {
			own.stop();
		}
	});

	test("a format asked for right after the style was changed is in the new style", async () => {
		const { s, own } = await realSession({}, ["file:///ws"]);
		try {
			const text = ":PROCEDURE Run;\n:RETURN 1;\n:ENDPROC;\n";
			let size = 0;
			s.sslSettings = () => ({ format: { indentStyle: "space", indentSize: size } });
			s.sslSettingsForUri = () => s.sslSettings();
			// Twenty changes, without a wait: an answer to the server's question comes too late for nearly every one.
			for (let i = 0; i < 20; i++) {
				size = 1 + (i % 8);
				s.configure();
				expect(/\n( *):RETURN/.exec(await s.formatText(text, { tabSize: 4, insertSpaces: false }))![1]).toHaveLength(size);
			}
		} finally {
			own.stop();
		}
	});

	test("a style that is taken away is gone from the server, which then answers as one that never had it", async () => {
		const { HOUSE_STYLE } = await import("../src/shared/styleProfile");
		const text = ':PROCEDURE Run;\n:DECLARE total;\n\n\n\ntotal := 1; /* a note */;\nRunSQL("select a from b where c = 1");\n:RETURN "select SAMPLE_ID, STATUS, PRIORITY, RECEIVED_ON from DEMO_SAMPLES where STATUS = ? and PRIORITY = ? order by RECEIVED_ON";\n:ENDPROC;\n';
		const answers = async ({ s, own }: Awaited<ReturnType<typeof realSession>>) => [
			await s.formatText(text, { tabSize: 4, insertSpaces: false }),
			(await own.ask("textDocument/codeAction", { textDocument: { uri: (await own.open("file:///ws/Run.ssl", text), "file:///ws/Run.ssl") }, range: { start: { line: 0, character: 0 }, end: { line: 9, character: 0 } }, context: { diagnostics: [] } })).map((a: any) => a.title),
		];
		const [fresh, after] = [await realSession(), await realSession(HOUSE_STYLE)];
		try {
			const plain = await answers(fresh);
			expect(plain[0]).toContain(':RETURN "select SAMPLE_ID, STATUS, PRIORITY, RECEIVED_ON from DEMO_SAMPLES where STATUS = ? and PRIORITY = ? order by RECEIVED_ON";');
			expect(await answers({ ...after, own: after.own })).not.toEqual(plain);
			after.s.sslSettings = () => ({});
			after.s.configure();
			expect(await answers(after)).toEqual(plain);
		} finally {
			fresh.own.stop();
			after.own.stop();
		}
	});

	test("a window/showMessage warning from the language server reaches onShowMessage", async () => {
		const { LspSession } = await import("../src/view/lsp/session");
		const s = new LspSession();
		const shown: { message: string; level: string }[] = [];
		s.onShowMessage = (message, level) => shown.push({ message, level });
		(s as any).client.receive(JSON.stringify({ jsonrpc: "2.0", method: "window/showMessage", params: { type: 2, message: "Rename left 2 calls of Total as written." } }));
		expect(shown).toEqual([{ message: "Rename left 2 calls of Total as written.", level: "warn" }]);
	});

	test("an answer about a text that has changed since is dropped: its places are no longer these", async () => {
		const { session: shared } = await import("../src/view/lsp/session");
		const request = shared.request;
		// A key is typed while the server works out its answer.
		(shared as any).request = async (method: string, params: object) => {
			const answer = await lsp!.ask(method, params);
			version++;
			return answer;
		};
		try {
			expect((await fixesAtAnd()).actions).toEqual([]);
			expect(await providers.DocumentHighlight.provideDocumentHighlights(model, at("nSum :=", 1))).toEqual([]);
			expect(await providers.SelectionRange.provideSelectionRanges(model, [at("SubStr", 2)])).toEqual([]);
		} finally {
			(shared as any).request = request;
		}
	});

	test("a rename takes the calls through :INCLUDE and of a method with it, and hands on what the server says of the rest", async () => {
		const { session: shared } = await import("../src/view/lsp/session");
		const texts = {
			"Dates/Limits.ssl": ":PROCEDURE MaxDays;\n	:RETURN 730;\n:ENDPROC;\n",
			"Dates/Walk.ssl": ':INCLUDE Dates.Limits;\n\n:PROCEDURE Walk;\n	:RETURN DoProc("MaxDays");\n:ENDPROC;\n',
			// Its own procedure of that name, and its own call of it: nothing to do with the rename.
			"Dates/Other.ssl": ':PROCEDURE MaxDays;\n	:RETURN 1;\n:ENDPROC;\n\n:PROCEDURE Use;\n	:RETURN DoProc("MaxDays");\n:ENDPROC;\n',
			"Dates/Rule.ssl": ':CLASS Rule;\n\n:PROCEDURE Title;\n	:RETURN "Routine";\n:ENDPROC;\n\n:PROCEDURE Describe;\n	:RETURN Me:Title();\n:ENDPROC;\n',
			// Whose object it is given, nothing here says.
			"Dates/Given.ssl": ":PROCEDURE Given;\n	:PARAMETERS oRule;\n	:RETURN oRule:Title();\n:ENDPROC;\n",
		};
		// On disk: the server finds a script that is included, or a class, in the folder it was given. The "~" is one that
		// the editor and Bun write differently in an address, as in a short Windows name (RUNNER~1): the editor's counts.
		const root = mkdtempSync(join(tmpdir(), "ssl-rename~1-"));
		const address = (name: string) => MockUri.parse(pathToFileURL(join(root, name)).href).toString();
		mkdirSync(join(root, "Dates"));
		for (const [each, text] of Object.entries(texts)) writeFileSync(join(root, each), text);
		const own = formatter(pinned!, {}, pathToFileURL(root).href);
		for (let i = 0; i < 100 && (await own.ask("ssl/callGraph", {})).indexing; i++) await Bun.sleep(20);
		const models = new Map<string, any>();
		for (const [name, text] of Object.entries(texts)) {
			const each = address(name);
			await own.open(each, text);
			const made = makeFakeModel(text, each);
			made.versions = 1;
			made.getVersionId = made.getAlternativeVersionId = () => made.versions;
			models.set(each, made);
		}
		const request = shared.request;
		(shared as any).request = own.ask;
		const told: any[] = [];
		const was = shared.onRenamed;
		shared.onRenamed = (rename) => told.push(rename);
		const shown: string[] = [];
		const show = shared.onShowMessage;
		shared.onShowMessage = (message) => shown.push(message);
		own.hear((method, params) => method === "window/showMessage" && (shared as any).client.receive(JSON.stringify({ jsonrpc: "2.0", method, params })));
		const rename = async (file: string, lineNumber: number, to: string) => {
			const of = models.get(address(file));
			const where = { lineNumber, column: 13 };
			await providers.Rename.resolveRenameLocation(of, where);
			const { edits } = await providers.Rename.provideRenameEdits(of, where, to);
			for (const edit of edits) models.get(edit.resource.toString()).versions++;
			await Bun.sleep(5);
			return edits.length;
		};
		try {
			expect(await rename("Dates/Limits.ssl", 1, "WalkLimit")).toBe(2);
			expect(told.pop()).toMatchObject({ from: "MaxDays", to: "WalkLimit", said: [] });
			expect(await rename("Dates/Rule.ssl", 3, "Heading")).toBe(2);
			const { from, said } = told.pop();
			expect([from, said.length]).toEqual(["Title", 1]);
			expect(said[0]).toContain("Rename left 1 call of Title");
			expect(said[0]).toContain("Dates/Given.ssl");
			// It is said with the rename, and not a second time by itself.
			expect(shown).toEqual([]);
		} finally {
			(shared as any).request = request;
			own.stop();
			rmSync(root, { recursive: true, force: true });
			shared.onRenamed = was;
			shared.onShowMessage = show;
			for (const each of models.values()) each.dispose();
		}
	});
});
