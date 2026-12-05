// View-layer runtime, bridge, SVG export, Palette, Read-Only, multi-root,
// 27-theme WCAG AA contrast, and source-invariant assurance tests for
// Blocks View & Call Graph (docs/features/blocks-view-and-call-graph.md).
import { afterAll, describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { TEMPLATES } from "../src/shared/houseStyle";
import { allOklchThemes } from "../src/shared/oklchTheme";
import type { Workspace } from "../src/shared/protocol";
import type { ActiveGraphBridge } from "../src/view/graph/graphBridge";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";
import { regionNameRefusal } from "../src/view/blocks/model";

// --- Minimal headless browser & Monaco shims (identical to r8bPanelsAndMenus.test.ts) ---
const storage = new Map<string, string>();
const origLocalStorage = (globalThis as any).localStorage;
const origWindow = (globalThis as any).window;
const origDocument = (globalThis as any).document;
const origSelf = (globalThis as any).self;
const hadLocalStorage = typeof origLocalStorage !== "undefined";
const hadWindow = typeof origWindow !== "undefined";
const hadDocument = typeof origDocument !== "undefined";
const hadSelf = typeof origSelf !== "undefined";

if (!hadLocalStorage) {
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
}
if (!hadWindow) {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		innerWidth: 1280,
		innerHeight: 900,
		addEventListener() {},
		removeEventListener() {},
		location: { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:5190" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
}
if (!hadDocument) {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: {} },
		head: { appendChild() {} },
		body: { style: {} },
		activeElement: null,
		getElementById: () => null,
		createElement: () => ({ style: {}, getContext: () => null }),
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
} else {
	if (!(globalThis as any).document.body) (globalThis as any).document.body = { style: {} };
	else if (!(globalThis as any).document.body.style) (globalThis as any).document.body.style = {};
	if (!(globalThis as any).document.addEventListener) (globalThis as any).document.addEventListener = () => {};
	if (!(globalThis as any).document.removeEventListener) (globalThis as any).document.removeEventListener = () => {};
	if (typeof (globalThis as any).document.querySelectorAll !== "function") (globalThis as any).document.querySelectorAll = () => [];
}
if (!hadSelf) (globalThis as any).self = globalThis;

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};

mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({
	default: class {},
}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
for (const lang of [
	"markdown", "sql", "yaml", "xml", "ini", "shell", "powershell", "bat",
	"javascript", "typescript", "html", "css", "scss", "less", "csharp", "vb",
	"razor", "pgsql", "mysql", "python", "java", "cpp", "php", "dockerfile",
	"graphql", "r", "perl", "ruby", "go", "rust", "fsharp",
]) {
	mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
}
const noopProxy = (base: Record<string, any> = {}): any =>
	new Proxy(base, {
		get(target, prop) {
			if (prop in target) return target[prop as any];
			return () => ({ dispose() {} });
		},
	});
mock.module("monaco-editor/editor/editor.api", () => ({
	Range: class {
		constructor(
			public startLineNumber: number,
			public startColumn: number,
			public endLineNumber: number,
			public endColumn: number,
		) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: {
		from: () => ({}),
		file: (p: string) => makeUri("file", p),
		parse: (raw: string) => {
			if (raw.startsWith("file://")) return makeUri("file", raw.slice("file://".length));
			if (raw.startsWith("untitled:")) return makeUri("untitled", raw.slice("untitled:".length));
			return makeUri("file", raw);
		},
	},
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: { KeyF: 36, KeyZ: 56, KeyY: 55 },
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
		SymbolKind: { Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Function: 11, Variable: 12, Constant: 13, String: 14, Object: 18, Key: 19, Struct: 22 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModels: () => [],
		getModel: () => null,
		createModel: () => null,
		onDidCreateModel: () => ({ dispose() {} }),
		setModelMarkers() {},
		getModelMarkers: () => [],
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));

const { documents, setState, state } = await import("../src/view/state");
const { activeBlocksView, registerBlocksView, unregisterBlocksView } = await import("../src/view/blocks/blocksBridge");
const { activeGraphBridge, registerGraphBridge } = await import("../src/view/graph/graphBridge");
const { pictureOf, savePicture } = await import("../src/view/graph/picture");
const { clampPaletteHeight, formatSnippetForEditor, insertSnippet, insertTemplate } = await import("../src/view/panels/Palette");
const { isPanelAvailable } = await import("../src/view/panels/registry");
const { closeReview, openReview } = await import("../src/view/editor/Review");

const ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const between = (src: string, start: string, end: string) => {
	const a = src.indexOf(start);
	const b = src.indexOf(end, a + start.length);
	if (a < 0 || b < 0) throw new Error(`Missing anchor: ${start} .. ${end}`);
	return src.slice(a, b);
};

const hex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const toHex = (r: number, g: number, b: number) =>
	"#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const mixHex = (aHex: string, pct: number, bHex: string) => {
	const a = hex(aHex);
	const b = hex(bHex);
	return toHex(a[0]! * pct + b[0]! * (1 - pct), a[1]! * pct + b[1]! * (1 - pct), a[2]! * pct + b[2]! * (1 - pct));
};

class MiniSvgNode {
	tagName: string;
	attrs = new Map<string, string>();
	children: MiniSvgNode[] = [];
	parentElement: MiniSvgNode | null = null;
	textContent = "";
	constructor(tagName: string, attrs: Record<string, string> = {}, textContent = "") {
		this.tagName = tagName;
		for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
		this.textContent = textContent;
	}
	appendChild(c: MiniSvgNode) {
		c.parentElement = this;
		this.children.push(c);
		return c;
	}
	setAttribute(k: string, v: string) {
		this.attrs.set(k, v);
	}
	removeAttribute(k: string) {
		this.attrs.delete(k);
	}
	remove() {
		if (!this.parentElement) return;
		const i = this.parentElement.children.indexOf(this);
		if (i >= 0) this.parentElement.children.splice(i, 1);
		this.parentElement = null;
	}
	cloneNode(deep = false): MiniSvgNode {
		const copy = new MiniSvgNode(this.tagName, Object.fromEntries(this.attrs), this.textContent);
		if (deep) for (const c of this.children) copy.appendChild(c.cloneNode(true));
		return copy;
	}
	querySelector(sel: string): MiniSvgNode | null {
		if (sel === ":scope > g[transform]") return this.children.find((c) => c.tagName === "g" && c.attrs.has("transform")) ?? null;
		if (sel === ":scope > defs") return this.children.find((c) => c.tagName === "defs") ?? null;
		return null;
	}
	querySelectorAll(list: string): MiniSvgNode[] {
		const classes = list.split(",").map((s) => s.trim().replace(/^\./, ""));
		const out: MiniSvgNode[] = [];
		const walk = (n: MiniSvgNode) => {
			for (const c of n.children) {
				const cls = (c.attrs.get("class") ?? "").split(/\s+/);
				if (classes.some((want) => cls.includes(want))) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	serialize(): string {
		const attrStr = [...this.attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join("");
		const inner = this.textContent + this.children.map((c) => c.serialize()).join("");
		return `<${this.tagName}${attrStr}>${inner}</${this.tagName}>`;
	}
}

afterAll(() => {
	closeReview();
	registerBlocksView(0, undefined);
	setState((s) => {
		s.workspace = null;
		s.centerView = "editors";
		s.groups = [{ tabs: [], active: null, pinned: [], mode: "text" }];
		s.activeGroup = 0;
		s.messages = [];
	});
	documents.clear();
	flush();
	if (!hadLocalStorage) delete (globalThis as any).localStorage;
	else (globalThis as any).localStorage = origLocalStorage;
	if (!hadWindow) delete (globalThis as any).window;
	else (globalThis as any).window = origWindow;
	if (!hadDocument) delete (globalThis as any).document;
	else (globalThis as any).document = origDocument;
	if (!hadSelf) delete (globalThis as any).self;
	else (globalThis as any).self = origSelf;
});

// =============================================================================
// 1. PHASE 2 RED->GREEN REGRESSIONS (B1-B7 & Q1-Q6)
// =============================================================================
describe("Phase 2 Red->Green Regressions (B1-B7 & Q1-Q6)", () => {
	test("[REQ-10][CTR-06][STATE-09][ERR-06][ERR-09] B1: BlocksView keyboard edit, commitCondition, formatLines, wrap, remove, addNewRegion & Ctrl+Z/Y enforce RO and beginEdit", () => {
		const src = readSrc("src/view/blocks/BlocksView.tsx");
		const onKey = between(src, "const onKey = (e: KeyboardEvent) => {", "let scroller:");
		expect(onKey).not.toContain("setEditing(node.key)");
		expect(onKey).not.toContain("setEditing(conditionKey(node))");
		expect(onKey).toContain("beginEdit(node.key)");
		expect(onKey).toContain("beginEdit(conditionKey(node))");
		expect(onKey).toMatch(/if\s*\(mod\s*&&\s*key\s*===\s*"z"\).*isPathReadOnly\(props\.path\)/s);

		const commitCondition = between(src, "const commitCondition = (n: Node, value: string) => {", "const commitEdit = (n: Node, text: string) => {");
		expect(commitCondition).toContain("isPathReadOnly(props.path)");

		const commitEdit = between(src, "const commitEdit = (n: Node, text: string) => {", "const drop = (e: DragEvent, line: number) => {");
		expect(commitEdit).toContain("isPathReadOnly(props.path)");

		const formatLines = between(src, "const formatLines = async (", "const formatEdited = async (");
		expect(formatLines).toContain("isPathReadOnly(props.path)");

		const wrap = between(src, "const wrap = async (n: Node) => {", "const remove = async (n: Node) => {");
		expect(wrap.slice(wrap.indexOf("if (!name) return;"))).toContain("isPathReadOnly(props.path)");

		const remove = between(src, "const remove = async (n: Node) => {", "const opened = (");
		expect(remove.slice(remove.indexOf('!== "Delete") return;'))).toContain("isPathReadOnly(props.path)");

		const addRegion = between(src, "const addNewRegion = async () => {", "const scrollToLocalProcedure = (");
		expect(addRegion.slice(addRegion.indexOf("if (!name) return;"))).toContain("isPathReadOnly(props.path)");
	});

	test("[REQ-11][REQ-13][REQ-18][KNOB-04][CTR-07][STATE-05] B2 & B7: Multi-root Call Graph uses relativeInWorkspace, workspaceKey folds/reset, folder-change refresh & folder-aware Impact test paths", () => {
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const appSrc = readSrc("src/view/App.tsx");

		expect(graphSrc).toContain("relativeInWorkspace(");
		expect(graphSrc).not.toContain("const rel = (path: string) => relativeTo(state.workspace?.root, path);");
		expect(graphSrc).not.toContain("const relFrom = (path: string) => relativeTo(root, path);");
		expect(graphSrc).toContain("workspaceKey()");
		expect(graphSrc).toContain("workspaceFolders()");
		expect(graphSrc).toContain("workspaceFoldersMemo");

		const appMount = between(appSrc, "const [graphMounted, setGraphMounted] = createSignal(false);", "const layout = () => state.settings.layout;");
		expect(appMount).toContain("workspaceKey()");

		expect(graphSrc).toContain("resolveWorkspaceDisplayPath");
		expect(graphSrc).toContain("isTestScriptInWorkspace");
	});

	test("[REQ-08] B3: BlocksView selectedKey resolves hidden cursor lines inside closed procedures, collapsed regions & docBlocks to visible enclosing card", () => {
		const src = readSrc("src/view/blocks/BlocksView.tsx");
		const selFn = between(src, "const selectedKey = () => {", "const clampLine = (line: number) => {");
		expect(selFn).toContain("resolveVisibleSelectionKey");
	});

	test("[CTR-11] B4: Call Graph .g-doc-pill and .graph-list-ticket-badge pass WCAG AA >= 4.5:1 across all 27 themes (including Split Warm & Stone)", () => {
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const extraCss = readSrc("src/view/graph/graphExtra.css");

		const badgeBlock = extraCss.match(/\.graph-list-ticket-badge\s*\{[^}]*\}/)?.[0] ?? "";
		const badgeColorVar = badgeBlock.match(/color:\s*var\((--[a-z-]+)\)/)?.[1];
		expect(badgeColorVar).toBeDefined();

		const docPillBlocks = [...graphSrc.matchAll(/class="g-doc-pill"[\s\S]{0,2500}?<\/g>/g)].map((m) => m[0]!);
		expect(docPillBlocks.length).toBe(2);
		const pillColorVars = docPillBlocks.flatMap((blk) => [...blk.matchAll(/fill:\s*"var\((--[a-z-]+)\)"/g)].map((m) => m[1]!));
		expect(pillColorVars.length).toBe(4);

		const allThemes = [
			{
				id: "classic-dark",
				bg: dark.colors["editor.background"]!,
				side: dark.colors["sideBar.background"]!,
				hover: dark.colors["list.hoverBackground"]!,
				acc: dark.colors["focusBorder"]!,
				fg: dark.colors["editor.foreground"]!,
				strong: dark.colors["tab.activeForeground"]!,
			},
			{
				id: "classic-light",
				bg: light.colors["editor.background"]!,
				side: light.colors["sideBar.background"]!,
				hover: light.colors["list.hoverBackground"]!,
				acc: light.colors["focusBorder"]!,
				fg: light.colors["editor.foreground"]!,
				strong: light.colors["tab.activeForeground"]!,
			},
			...allOklchThemes().map((t) => ({
				id: t.id,
				bg: t.studio.editorBg ?? t.colors["editor.background"]!,
				side: t.studio.editorStripBg ?? t.colors["sideBar.background"]!,
				hover: t.studio.editorLineHl ?? t.studio.hover,
				acc: t.studio.editorAccent ?? t.colors["focusBorder"]!,
				fg: t.studio.editorFg ?? t.colors["editor.foreground"]!,
				strong: t.studio.editorStrong ?? t.studio.strongFg,
			})),
		];
		const pickToken = (t: (typeof allThemes)[number], cssVar: string) => {
			if (cssVar === "--accent") return t.acc;
			if (cssVar === "--strong-fg") return t.strong;
			if (cssVar === "--fg") return t.fg;
			throw new Error(`Unexpected CSS var: ${cssVar}`);
		};

		const failures: string[] = [];
		for (const t of allThemes) {
			const badgeFg = pickToken(t, badgeColorVar!);
			for (const [surfaceName, surf] of [
				["bg", t.bg],
				["side", t.side],
				["hover", t.hover],
			] as const) {
				const ratio = contrast(badgeFg, mixHex(t.acc, 0.1, surf));
				if (ratio < TEXT) failures.push(`${t.id} ticket-badge on ${surfaceName}: ${ratio.toFixed(2)}`);
			}
			for (const pv of pillColorVars) {
				const pillFg = pickToken(t, pv);
				const ratio = contrast(pillFg, mixHex(t.acc, 0.12, t.side));
				if (ratio < TEXT) failures.push(`${t.id} g-doc-pill (${pv}): ${ratio.toFixed(2)}`);
			}
		}
		expect(failures).toEqual([]);
	});

	test("[ERR-04] B5: regionNameRefusal rejects blank and whitespace-only names and BlocksView trims accepted region names", () => {
		expect(regionNameRefusal("")).toBeString();
		expect(regionNameRefusal("   ")).toBeString();
		expect(regionNameRefusal("\t  \t")).toBeString();
		expect(regionNameRefusal("Helpers")).toBeNull();

		const src = readSrc("src/view/blocks/BlocksView.tsx");
		const wrap = between(src, "const wrap = async (n: Node) => {", "const remove = async (n: Node) => {");
		expect(wrap).toContain("name.trim()");
		const addRegion = between(src, "const addNewRegion = async () => {", "const scrollToLocalProcedure = (");
		expect(addRegion).toContain("name.trim()");
	});

	test("[REQ-07][CTR-07][STATE-03] B6 & Q1: BlocksView keys session cache reset on workspaceKey() and scopes card drag formatting to effectiveSettingsForPath(props.path).formatOnSave", () => {
		const src = readSrc("src/view/blocks/BlocksView.tsx");
		const resetBlock = between(src, "// Clear per-file fold & expanded-code memory", "// Reset workbench filter");
		expect(resetBlock).toContain("workspaceKey()");

		const dropCard = between(src, "const dropCardPayload = async (", "const insertRawAt = (");
		expect(dropCard).toContain("effectiveSettingsForPath(props.path).formatOnSave");
		expect(dropCard).not.toContain("state.settings.formatOnSave");
	});

	test("[REQ-18] Q5: GraphView opens searchable quickPick over tickets, scripts, and procedures when Impact runs with no active ticket or focused node", () => {
		const src = readSrc("src/view/graph/GraphView.tsx");
		const impactFn = between(src, "const runTicketImpactAnalysis = async (", "let handledImpactReq = 0;");
		expect(impactFn).toContain("buildImpactPickTargets");
		expect(impactFn).toMatch(/quickPick(?:<[^>]+>)?\(/);
	});

	test("[REQ-19][CTR-06][STATE-09][ERR-08][ERR-09] Q6: savePicture refuses Read-Only Primary before prompting and guards workspace switch across async dialogs", () => {
		const src = readSrc("src/view/graph/picture.ts");
		const fn = src.slice(src.indexOf("export async function savePicture("));
		const roIdx = fn.indexOf("isPrimaryReadOnly");
		const askIdx = fn.indexOf("await ask(");
		expect(roIdx).toBeGreaterThan(-1);
		expect(askIdx).toBeGreaterThan(roIdx);
		expect(fn).toContain("workspaceKey()");
		expect(fn).toContain("isPathReadOnly(path)");
	});

	test("[REQ-19][CTR-09][CTR-11] N1 (Pass 1 QA ratchet): pictureOf reads --bg from svg before documentElement so Split Warm exports light paper behind dark ink", () => {
		const origGetComputedStyle = (globalThis as any).getComputedStyle;
		const origXMLSerializer = (globalThis as any).XMLSerializer;
		try {
			const svg = new MiniSvgNode("svg");
			const g = new MiniSvgNode("g", { transform: "translate(0,0)" });
			g.appendChild(new MiniSvgNode("text", { class: "g-fold-name" }, "Orders.ssl"));
			svg.appendChild(g);

			// Split Warm: documentElement has dark chrome --bg (#17120c), while svg inside .graph has light paper --bg (#fbf5ec)
			(globalThis as any).getComputedStyle = (el: unknown) => ({
				getPropertyValue: (k: string) => {
					if (k === "--bg") return el === svg ? "#fbf5ec" : "#17120c";
					if (k === "fill") return "rgb(31, 29, 26)";
					return "";
				},
			});
			(globalThis as any).XMLSerializer = class {
				serializeToString(node: MiniSvgNode) {
					return node.serialize();
				}
			};
			const splitExport = pictureOf(svg as any, { width: 200, height: 100 });
			expect(splitExport).toContain('fill="#fbf5ec"');
			expect(splitExport).not.toContain('fill="#17120c"');

			// Fallback to documentElement when svg has no local --bg override
			(globalThis as any).getComputedStyle = (el: unknown) => ({
				getPropertyValue: (k: string) => (k === "--bg" ? (el === svg ? "" : "#1e1e1e") : ""),
			});
			const fallbackExport = pictureOf(svg as any, { width: 200, height: 100 });
			expect(fallbackExport).toContain('fill="#1e1e1e"');
		} finally {
			(globalThis as any).getComputedStyle = origGetComputedStyle;
			(globalThis as any).XMLSerializer = origXMLSerializer;
		}
	});

	test("[REQ-05][REQ-08][STATE-09] N2 (Pass 1 QA ratchet): BlocksView uses collectVisibleBlocks & resolveBlockKeyAction so closed ClassCard and EntryCard never trap editing()", () => {
		const src = readSrc("src/view/blocks/BlocksView.tsx");
		const visFn = between(src, "const visible = () => {", "const selectedNode = () => {");
		expect(visFn).toContain("collectVisibleBlocks(");
		const onKey = between(src, "const onKey = (e: KeyboardEvent) => {", "let scroller:");
		expect(onKey).toContain("resolveBlockKeyAction(");
	});

	test("[REQ-18] N3 (Pass 1 QA ratchet): GraphView Impact uses resolveImpactSeedMode so stale filter().focus never hijacks Q5 QuickPick in all/cross modes", () => {
		const src = readSrc("src/view/graph/GraphView.tsx");
		const impactFn = between(src, "const runTicketImpactAnalysis = async (", "let handledImpactReq = 0;");
		expect(impactFn).toContain("resolveImpactSeedMode(");
		const toolbarImpact = between(src, 'title="Run transitive Impact / Blast-Radius Analysis', "<Icon name=\"flame\" />");
		expect(toolbarImpact).not.toContain("else if (filter().focus)");
	});

	test("[REQ-18][CTR-06][STATE-09][ERR-09] N4 (Pass 1 QA ratchet): appendImpactToTicket refuses RO Primary pre-prompt and async pickers guard workspaceKey()", () => {
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const appendFn = between(graphSrc, "const appendImpactToTicket = async () => {", "const toggleTicketSubgraph = () => {");
		const roIdx = appendFn.indexOf("isPrimaryReadOnly");
		const pickIdx = appendFn.indexOf("await pickTicketQuickPick(");
		expect(roIdx).toBeGreaterThan(-1);
		expect(pickIdx).toBeGreaterThan(roIdx);
		expect(appendFn).toContain("currentFoldKey()");

		const focusTicketBlock = between(graphSrc, 'label: "Focus script linked to a ticket…"', 'label: "Save picture…"');
		expect(focusTicketBlock).toContain("currentFoldKey()");

		const paletteSrc = readSrc("src/view/panels/Palette.tsx");
		const overlayFn = between(paletteSrc, "const pickGraphTicketOverlay = async () => {", "const fixPlanDriftWithAgent =");
		expect(overlayFn).toContain("workspaceKey()");
	});

	test("[KNOB-03][KNOB-08] N5 (Pass 1 QA ratchet): Spec defaults match GraphView filter depth (1) and Impact hops (4)", () => {
		const spec = readSrc("docs/features/blocks-view-and-call-graph.md");
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		expect(graphSrc).toContain('createSignal<Filter>({ mode: "all", depth: 1 })');
		expect(graphSrc).toContain("const [impactHops, setImpactHops] = createSignal(4);");
		expect(spec).toContain("| `KNOB-03` | Graph filter | `all`, `depth:1` |");
		expect(spec).toContain("| `KNOB-08` | Impact hops | `4` (def), `1..6` |");
	});

	test("[ERR-04][STATE-09] P3-a & P3-b (Pass 1 QA ratchet): addNewRegion uses tailored refusal copy and scriptCalls checks disposed before scheduling retry timer", () => {
		const src = readSrc("src/view/blocks/BlocksView.tsx");
		const addRegion = between(src, "const addNewRegion = async () => {", "const scrollToLocalProcedure = (");
		expect(addRegion).toContain('regionNameRefusal(name, "added")');
		const callsBlock = between(src, "// Live call relationships from starlims-lsp", "// Live Monaco diagnostics tallied per card span.");
		expect(callsBlock).toContain("callsDisposed");
	});

	test("[REQ-04][REQ-05][REQ-08][KNOB-09][CTR-11][STATE-09] M1, M2 & P3-c (Pass 2 QA ratchet): BlocksView wires hideEntries, non-editable closer guard & comment-only collapseAll; GraphView puts Impact drawer inside .graph-body with wrapping header", () => {
		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		const visFn = between(blocksSrc, "const visible = () => {", "const selectedNode = () => {");
		expect(visFn).toContain("hideEntries: Boolean(normFilter())");

		const editableLine = blocksSrc.split("\n").find((l) => l.includes("const editable = (n: Node) =>")) ?? "";
		expect(editableLine).toContain("isNonEditableCloser");

		const collapseFn = between(blocksSrc, "const collapseAll = (all: boolean) => {", "const totalDiag =");
		expect(collapseFn).not.toContain('c.kind === "block"');
		expect(collapseFn).toContain('if (c.kind === "comment") all ? collapsed().add(c.fold) : collapsed().delete(c.fold);');

		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		expect(graphSrc).toContain('class="graph-body"');
		const impactDrawer = between(graphSrc, "<aside", "aria-label={`Impact analysis");
		const asideFull = between(graphSrc, "<aside", "</aside>");
		expect(impactDrawer).toBeDefined();
		expect(asideFull).toContain('top: "8px"');
		expect(asideFull).toContain('"flex-wrap": "wrap"');
	});

	test("[REQ-04][REQ-18][KNOB-09][CTR-11] R1 & R2 (Pass 3 QA ratchet): Impact header gives title group >=130px wrapping floor with right-aligned controls, and spec Collapse all prose matches M2", () => {
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const headerBlock = between(graphSrc, "<aside", "Copy Markdown");
		expect(headerBlock).toContain('flex: "1 1 130px"');
		expect(headerBlock).toContain('"min-width": "130px"');
		expect(headerBlock).toContain('"margin-left": "auto"');
		expect(headerBlock).toContain('"white-space": "nowrap"');

		const spec = readSrc("docs/features/blocks-view-and-call-graph.md");
		expect(spec).not.toContain("control-flow/comment blocks");
		expect(spec).toContain("comment banners");
	});
});

// =============================================================================
// 2. RUNTIME BEHAVIOR: SVG EXPORT, BRIDGES, PALETTE AVAILABILITY & RO GUARDS
// =============================================================================
describe("Runtime View Contracts — SVG Picture Export, Bridges & Palette", () => {
	test("[REQ-19][CTR-09][ERR-08][ERR-09] pictureOf strips .g-far/.g-edge-hit, XML-escapes --bg, and savePicture refuses RO Primary immediately without prompting", async () => {
		const origGetComputedStyle = (globalThis as any).getComputedStyle;
		const origXMLSerializer = (globalThis as any).XMLSerializer;
		try {
			(globalThis as any).getComputedStyle = () => ({
				getPropertyValue: (k: string) => (k === "--bg" ? `"#fff" & <script>` : k === "fill" ? "#111" : ""),
			});
			(globalThis as any).XMLSerializer = class {
				serializeToString(node: MiniSvgNode) {
					return node.serialize();
				}
			};
			const svg = new MiniSvgNode("svg");
			const g = new MiniSvgNode("g", { transform: "translate(0,0)" });
			g.appendChild(new MiniSvgNode("rect", { class: "g-node", width: "40", height: "20" }));
			g.appendChild(new MiniSvgNode("path", { class: "g-edge-hit", d: "M0,0" }));
			g.appendChild(new MiniSvgNode("text", { class: "g-far" }, "FarLabel"));
			svg.appendChild(g);

			// Invalid sizes return empty string
			expect(pictureOf(svg as any, { width: 0, height: 100 })).toBe("");
			expect(pictureOf(svg as any, { width: Number.NaN, height: 100 })).toBe("");

			// Valid export strips interactive hit/far layers and XML-escapes background
			const exported = pictureOf(svg as any, { width: 120, height: 80 });
			expect(exported).toContain(`&quot;#fff&quot; &amp; &lt;script&gt;`);
			expect(exported).not.toContain("FarLabel");
			expect(exported).not.toContain("M0,0");
			expect(exported).toContain("<rect");

			// Runtime Q6 proof: RO Primary workspace refuses savePicture synchronously before opening ask()
			const roWs: Workspace = {
				root: "/ro-primary",
				name: "FrozenProd",
				folders: [{ path: "/ro-primary", name: "FrozenProd", primary: true, readOnly: true }],
			};
			setState((s) => {
				s.workspace = roWs;
				s.messages = [];
			});
			flush();
			await savePicture(svg as any, { width: 120, height: 80 }, "graph.svg");
			flush();
			const messages = snapshot(state).messages;
			expect(messages.some((m) => m.text.includes("FrozenProd") && m.text.includes("read-only"))).toBe(true);
		} finally {
			(globalThis as any).getComputedStyle = origGetComputedStyle;
			(globalThis as any).XMLSerializer = origXMLSerializer;
		}
	});

	test("[REQ-20][REQ-21][REQ-22][KNOB-01][KNOB-10][CTR-05][CTR-06][ERR-09] Palette availability, preview clamp, snippet format, blocksBridge, graphBridge & RO insert guards", async () => {
		// Palette availability (REQ-20) reads reactive state.centerView, activePath() & doc languageId
		const checkAvail = (centerView: "editors" | "graph", active: string | null, lang = "ssl", binary = false) => {
			if (active) {
				documents.set(active, { path: active, binary, model: { getLanguageId: () => lang } as any } as any);
			}
			setState((s) => {
				s.centerView = centerView;
				s.groups = [{ tabs: active ? [active] : [], active, pinned: [], mode: "text" }];
				s.activeGroup = 0;
				s.kindVersion += 1;
			});
			flush();
			return isPanelAvailable("palette");
		};
		expect(checkAvail("graph", null)).toBe(true);
		expect(checkAvail("editors", "/ws/Orders.ssl", "ssl")).toBe(true);
		expect(checkAvail("editors", "/ws/Notes.md", "markdown")).toBe(true);
		expect(checkAvail("editors", "/ws/Flow.plan.json", "json")).toBe(true);
		expect(checkAvail("editors", "/ws/data.json", "json")).toBe(false);
		expect(checkAvail("editors", "/ws/img.png", "ssl", true)).toBe(false);
		expect(checkAvail("editors", null)).toBe(false);

		// Palette preview dock height clamping (KNOB-10: 80..440, default 190)
		expect(clampPaletteHeight(null)).toBe(190);
		expect(clampPaletteHeight("not-a-number")).toBe(190);
		expect(clampPaletteHeight("20")).toBe(80);
		expect(clampPaletteHeight("999")).toBe(440);
		expect(clampPaletteHeight("260")).toBe(260);
		expect(formatSnippetForEditor("SELECT 1", "query.sql", false)).toBe("SELECT 1");

		// graphBridge registration & cleanup (REQ-22, CTR-05)
		const actions: string[] = [];
		const fakeBridge: ActiveGraphBridge = {
			mode: () => "graph",
			setMode: (m) => actions.push(`mode:${m}`),
			filterMode: () => "all",
			setFilterMode: (m) => actions.push(`filter:${m}`),
			folding: () => true,
			allFolded: () => false,
			anyFolded: () => false,
			foldAll: (f) => actions.push(`fold:${f}`),
			gathered: () => true,
			toggleGathered: () => actions.push("gather"),
			unresolved: () => true,
			unresolvedCount: () => 1,
			toggleUnresolved: () => actions.push("unresolved"),
			fit: () => actions.push("fit"),
			refresh: () => actions.push("refresh"),
			tally: () => "1 script, 2 procedures",
			legend: () => [],
			targets: () => [{ id: "/ws/A.ssl#", label: "A.ssl", meta: "2 procedures" }],
			focusTarget: (id) => actions.push(`focus:${id}`),
		};
		const disposeGraph = registerGraphBridge(fakeBridge);
		flush();
		try {
			expect(activeGraphBridge()).toBe(fakeBridge);
			activeGraphBridge()!.setMode("list");
			activeGraphBridge()!.setFilterMode("cross");
			activeGraphBridge()!.fit();
			expect(actions).toEqual(["mode:list", "filter:cross", "fit"]);
		} finally {
			disposeGraph();
			flush();
		}
		expect(activeGraphBridge()).toBeNull();

		// blocksBridge routing + RO folder refusal in insertTemplate & insertSnippet (REQ-21, CTR-05, CTR-06, ERR-09)
		const inserted: string[] = [];
		const handle = { path: "/ws/Orders.ssl", insertText: (text: string) => (inserted.push(text), true) };
		setState((s) => {
			s.workspace = {
				root: "/ws",
				name: "WS",
				folders: [
					{ path: "/ws", name: "WS", primary: true, readOnly: false },
					{ path: "/ro", name: "FrozenLib", primary: false, readOnly: true },
				],
			};
			s.centerView = "editors";
			s.groups = [{ tabs: ["/ws/Orders.ssl"], active: "/ws/Orders.ssl", pinned: [], mode: "blocks" }];
			s.activeGroup = 0;
			s.messages = [];
		});
		documents.set("/ws/Orders.ssl", { path: "/ws/Orders.ssl", binary: false, model: {} as any } as any);
		registerBlocksView(0, handle);
		flush();
		try {
			expect(activeBlocksView()).toBe(handle);
			insertTemplate(TEMPLATES[0]!);
			expect(inserted.length).toBe(1);

			// Switching to Call Graph, Text mode, or ReviewView blocks BlocksBridge insertion
			setState((s) => {
				s.centerView = "graph";
			});
			flush();
			expect(activeBlocksView()).toBeUndefined();
			setState((s) => {
				s.centerView = "editors";
				s.groups[0]!.mode = "text";
			});
			flush();
			expect(activeBlocksView()).toBeUndefined();
			setState((s) => {
				s.groups[0]!.mode = "blocks";
			});
			await openReview({
				title: "Diff",
				original: "a",
				proposed: "b",
				language: "ssl",
				compare: { left: "Before", right: "After" },
				replaceable: true,
				onAccept: () => {},
			});
			flush();
			insertTemplate(TEMPLATES[0]!);
			expect(inserted.length).toBe(1);
			closeReview();
			flush();

			// RO folder file blocks both insertTemplate and insertSnippet without touching BlocksBridge
			documents.set("/ro/Frozen.ssl", { path: "/ro/Frozen.ssl", binary: false, model: {} as any } as any);
			setState((s) => {
				s.groups = [{ tabs: ["/ro/Frozen.ssl"], active: "/ro/Frozen.ssl", pinned: [], mode: "blocks" }];
				s.messages = [];
			});
			flush();
			const beforeCount = inserted.length;
			insertTemplate(TEMPLATES[0]!);
			await insertSnippet(
				{ path: "/ws/docs/knowledge/snippets/demo.ssl", name: "demo.ssl", exists: true, group: "knowledge", kind: "snippets" } as any,
				async () => ":RETURN 1;",
			);
			flush();
			expect(inserted.length).toBe(beforeCount);
			expect(snapshot(state).messages.some((m) => m.text.toLowerCase().includes("read-only"))).toBe(true);
		} finally {
			expect(unregisterBlocksView(0, handle)).toBe(true);
			expect(unregisterBlocksView(0, handle)).toBe(false);
		}
	});
});

// =============================================================================
// 3. ARCHITECTURAL CONTRACTS, UI INVARIANTS & PUBLIC REPO HYGIENE
// =============================================================================
describe("Architectural Contracts & Source Invariants (CTR-01..12, STATE-04, ERR-01..07)", () => {
	test("[CTR-01][CTR-05] Zero local SSL parser/formatter, no static ../commands import in BlocksView, cross-file drag guard & defaultPrevented seam guard", () => {
		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		// BlocksView must NEVER statically import ../commands (circular dependency guard)
		expect(blocksSrc).not.toMatch(/^\s*import\s+[^\n]*from\s+["']\.\.\/commands["']/m);
		// Cross-file card drag guard & defaultPrevented drop seam guard
		expect(blocksSrc).toContain("payload.path !== props.path");
		expect(blocksSrc).toContain("if (!e.defaultPrevented)");
		// Zero local SSL formatter/tokenizer implementations in blocks or graph modules
		expect(blocksSrc).toContain('session.request("ssl/syntaxTree"');
		expect(blocksSrc).toContain("session.formatRanges(");
		expect(readSrc("src/view/graph/load.ts")).toContain('session.supports("ssl/callGraph")');
		expect(graphSrc).toContain("loadGraph(");
	});

	test("[REQ-04][REQ-08][KNOB-09] Q3 & Q4 invariants: Collapse all preserves open region lanes, Expand code opens all, Enter/F2 toggles proc code frame vs nested beginEdit", () => {
		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		// Q3: Collapse all closes code frames & collapses non-region blocks while leaving regions expanded; Expand unfolds regions too
		const collapseFn = between(blocksSrc, "const collapseAll = (all: boolean) => {", "return (");
		expect(collapseFn).toContain('if (c.kind === "comment") all ? collapsed().add(c.fold) : collapsed().delete(c.fold);');
		expect(collapseFn).toContain('if (c.kind === "region" && !all) collapsed().delete(c.fold);');
		const onKey = between(blocksSrc, "const onKey = (e: KeyboardEvent) => {", "let scroller:");
		// Q4 & N2: onKey dispatches through resolveBlockKeyAction (procedure/class/entry frame toggle vs mounted beginEdit)
		expect(onKey).toContain("resolveBlockKeyAction(");
		expect(onKey).toContain('if (action.type === "toggle-proc") return toggleCodeOpen(procCodeKey(node));');
		expect(onKey).toContain('if (action.type === "toggle-class") return toggleCodeOpen(`class:${node.start}`);');
		expect(onKey).toContain('if (action.type === "edit-node") return beginEdit(node.key);');
		expect(onKey).toContain('if (action.type === "edit-cond") return beginEdit(conditionKey(node));');
	});

	test("[STATE-04][ERR-01][ERR-02][ERR-03][ERR-05][ERR-07][CTR-11] Persistent Graph mount, RegionBoundary isolation, Split Warm polarity, ELK error clear, empty condition & snippet error guards", () => {
		const appSrc = readSrc("src/view/App.tsx");
		const editorSrc = readSrc("src/view/editor/EditorGroup.tsx");
		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const styleCss = readSrc("src/view/style.css");
		const paletteSrc = readSrc("src/view/panels/Palette.tsx");

		// STATE-04: GraphView stays mounted via display:none when editors active
		expect(appSrc).toContain("graphMounted()");
		expect(appSrc).toMatch(/display:\s*state\.centerView === "graph"\s*\?\s*"flex"\s*:\s*"none"/);

		// ERR-01: BlocksView isolated inside RegionBoundary in EditorGroup
		expect(editorSrc).toMatch(/<RegionBoundary[^>]*>\s*<BlocksView/s);

		// ERR-03: Layout failed notice cleared on next successful layout
		expect(graphSrc).toContain('if (progress().startsWith("Layout failed: ")) setProgress("");');
		expect(graphSrc).toContain("setProgress(`Layout failed: ${e?.message ?? e}`);");

		// ERR-05: Empty condition refused cleanly
		expect(blocksSrc).toContain("A condition cannot be empty; edit the statement in text to remove it.");

		// ERR-07: Snippet read errors notified and binary files skipped cleanly
		const dropSnippet = between(blocksSrc, "const dropSnippetFile = async (", "const endLine = () =>");
		expect(dropSnippet).toContain("if (res.binary) return;");
		expect(dropSnippet).toContain("The snippet could not be read:");

		// Palette async workspaceKey guard
		expect(paletteSrc).toContain("workspaceKey() !== startWs");

		// CTR-11: Split Warm editor polarity re-scoping includes both .blocks and .graph
		const splitLine = styleCss.split("\n").find((l) => l.includes('[data-split="true"]') && l.includes(".blocks")) ?? "";
		expect(splitLine).toContain(".blocks");
		expect(splitLine).toContain(".graph");
	});

	test("[CTR-12] Public repository hygiene: zero forbidden work or legacy demo identifiers across Blocks, Graph, Palette, and spec", () => {
		const scanFiles = [
			"docs/features/blocks-view-and-call-graph.md",
			"src/view/panels/Palette.tsx",
			"test/blocksGraphAssurance.test.ts",
			"test/blocksGraphViewAssurance.test.ts",
			...readdirSync(resolve(ROOT, "src/view/blocks")).map((f) => join("src/view/blocks", f)),
			...readdirSync(resolve(ROOT, "src/view/graph")).map((f) => join("src/view/graph", f)),
		];
		const forbidden = [
			new RegExp("\\b" + "BA" + "L\\b"),
			new RegExp("\\b" + "BAL_" + "[A-Z0-9_]+"),
			new RegExp("\\b" + "balance" + "Demo\\b", "i"),
		];
		for (const rel of scanFiles) {
			const content = readSrc(rel);
			for (const rx of forbidden) {
				expect(rx.test(content), `Forbidden pattern ${rx} found in ${rel}`).toBe(false);
			}
		}
	});
});
