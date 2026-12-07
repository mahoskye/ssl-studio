// Spec-derived backend, shared, pairwise, and state-machine assurance tests
// for Search & Replace (docs/features/search-and-replace.md).
// Covers: B1, B5, B6, B8, B10d, Q3, Q5, Matrix #1 (pairwise.py, 8 rows / 60 pairs),
// 80-step seeded createAsyncQuery FSM, and 100-step seeded Search/Replace/History FSM.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEffect, createMemo, createRoot, createSignal, flush } from "solid-js";
import { createBackend, type Host } from "../src/bun/backend";
import { encode } from "../src/bun/encoding";
import { dirs } from "../src/bun/paths";
import { WorkspaceFiles } from "../src/bun/workspace";
import { WorkspaceCollection } from "../src/bun/workspaceCollection";
import { createMultiRootFileFilter, folderPattern } from "../src/shared/fileGlob";
import { overlapsProtectedSpan, planLineBreadcrumb, protectedMarkdownSpans, replaceSafeInText } from "../src/shared/menuBar";
import {
	applyPreserveCase,
	becomesFound,
	changedSinceSearch,
	excerptForMatch,
	folderScope,
	matchesOn,
	openBatches,
	REGEX_MAX_LINE_LENGTH,
	replaceFound,
	replaceIn,
	replacePreviewTitle,
	replaceQuestion,
	replaceSearched,
	SEARCH_LIMIT,
	SEARCH_LINE_WINDOW,
	SEARCH_MAX_TEXT,
	SEARCH_OPEN_BATCH,
	searchBoxMoved,
	searchedWords,
	searchPattern,
	textMark,
	withGroups,
	type SearchOptions,
} from "../src/shared/searchPattern";
import { createAsyncQuery } from "../src/view/asyncQuery";
import {
	buildSearchTree,
	byLine,
	collectTreeFolderKeys,
	formatPlaceTrail,
	formatReadOnlySkipNote,
	markedColumns,
	parseDocFilterTokens,
	pruneSearchHitsToWorkspace,
	resolveSearchQuery,
	searchScopeMoved,
	searchShortfall,
	segments,
	shortfallBlocksReplace,
	shortfallCount,
	shouldLetSearchHandleAltKey,
	splitResultPath,
	stepResultKey,
	stripTokenSpans,
	timedOutEmpty,
} from "../src/view/panels/searchLines";

const baseDir = mkdtempSync(join(tmpdir(), "ssl-search-assurance-"));
afterAll(() => rmSync(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const fresh = (name: string) => {
	const dir = join(baseDir, name);
	mkdirSync(dir, { recursive: true });
	return dir;
};

const host: Host = { app: "test", kind: "browser", pick: async () => null, trash: async () => {}, emit: () => {}, quit: () => {} };

async function withIsolatedDirs<T>(name: string, work: (d: { data: string }) => Promise<T>): Promise<T> {
	const prev = { ...dirs };
	const sandbox = fresh(name);
	Object.assign(dirs, { config: join(sandbox, "config"), data: join(sandbox, "data"), state: join(sandbox, "state") });
	try {
		return await work({ data: dirs.data });
	} finally {
		Object.assign(dirs, prev);
	}
}

const makeRng = (seed: number) => () => {
	seed |= 0;
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// =============================================================================
// 1. Phase 2 Bug Ratchets (B1, B5, B6, B8, B10d)
// =============================================================================

describe("Phase 2 Bug Ratchets — B1, B5, B6, B8, B10d", () => {
	test("[REQ-04][REQ-18][CTR-05] B1: multi-root searchScan honors slash-anchored excludes (Code only docs/** and folder-prefixed Lib/**)", async () => {
		const appDir = fresh("b1-app");
		const libDir = fresh("b1-lib");
		mkdirSync(join(appDir, "src"), { recursive: true });
		mkdirSync(join(appDir, "docs"), { recursive: true });
		mkdirSync(join(appDir, "design"), { recursive: true });
		mkdirSync(join(libDir, "src"), { recursive: true });
		mkdirSync(join(libDir, "docs"), { recursive: true });
		writeFileSync(join(appDir, "src", "Rule.ssl"), "NEEDLE_B1 := 1;\n");
		writeFileSync(join(appDir, "docs", "Spec.md"), "NEEDLE_B1 in app docs\n");
		writeFileSync(join(appDir, "design", "Flow.plan.json"), '{"title":"NEEDLE_B1"}\n');
		writeFileSync(join(libDir, "src", "Helper.ssl"), "NEEDLE_B1 := 2;\n");
		writeFileSync(join(libDir, "docs", "Ref.md"), "NEEDLE_B1 in lib docs\n");

		const ws = WorkspaceCollection.fromFolders([
			{ path: appDir, name: "App", primary: true },
			{ path: libDir, name: "Lib", readOnly: true },
		]);
		try {
			// Code-only style exclude: docs/**, design/** must exclude BOTH roots' docs/ & design/
			const codeOnly = await ws.searchScan("NEEDLE_B1", { exclude: "docs/**, design/**" });
			expect(codeOnly.hits.map((h) => h.path).sort()).toEqual(
				[join(appDir, "src", "Rule.ssl"), join(libDir, "src", "Helper.ssl")].sort(),
			);

			// Folder-prefixed exclude: Lib/** must exclude everything inside Lib
			const noLib = await ws.searchScan("NEEDLE_B1", { exclude: "Lib/**" });
			expect(noLib.hits.every((h) => h.path.startsWith(appDir))).toBe(true);
			expect(noLib.hits).toHaveLength(3);

			// Combined folder-prefixed include + relative exclude: include App/**, exclude docs/**
			const appNoDocs = await ws.searchScan("NEEDLE_B1", { include: "App/**", exclude: "docs/**" });
			expect(appNoDocs.hits.map((h) => h.path).sort()).toEqual(
				[join(appDir, "design", "Flow.plan.json"), join(appDir, "src", "Rule.ssl")].sort(),
			);

			// Combined relative include + folder-prefixed exclude: include src/**, exclude Lib/src/**
			const srcNoLib = await ws.searchScan("NEEDLE_B1", { include: "src/**", exclude: "Lib/src/**" });
			expect(srcNoLib.hits.map((h) => h.path)).toEqual([join(appDir, "src", "Rule.ssl")]);

			// Pure helper direct verification
			const f = createMultiRootFileFilter("App/**", "docs/**");
			expect(f("src/Rule.ssl", "App/src/Rule.ssl")).toBe(true);
			expect(f("docs/Spec.md", "App/docs/Spec.md")).toBe(false);
			expect(f("src/Helper.ssl", "Lib/src/Helper.ssl")).toBe(false);
		} finally {
			ws.close();
		}
	});

	test("[CTR-08][STATE-08] B5: createAsyncQuery reports loading === true immediately when source cycles X -> false -> X and handles NaN/mutate", async () => {
		const resolvers: ((v: string) => void)[] = [];
		const observations: string[] = [];
		const ctx = createRoot((dispose) => {
			const [key, setKey] = createSignal<string | number | false>("alpha");
			const [data, actions] = createAsyncQuery(key, () => new Promise<string>((resolve) => resolvers.push(resolve)));
			const summary = createMemo(() => `${String(key())}:${data.loading ? "loading" : "idle"}:${data() ?? "-"}`);
			createEffect(
				() => summary(),
				(s) => void observations.push(s),
			);
			return { setKey, data, actions, dispose };
		});
		try {
			flush();
			expect(resolvers).toHaveLength(1);
			resolvers[0]!("res-1");
			await Promise.resolve();
			await Promise.resolve();
			flush();
			expect(ctx.data.loading).toBe(false);
			expect(ctx.data()).toBe("res-1");

			// Clear source to false
			ctx.setKey(false);
			flush();
			expect(ctx.data.loading).toBe(false);
			expect(ctx.data()).toBeUndefined();

			// Re-set source to exact same key "alpha": reactive reader MUST see loading === true on first flush!
			observations.length = 0;
			ctx.setKey("alpha");
			flush();
			expect(observations).toEqual(["alpha:loading:-"]);
			expect(ctx.data.loading).toBe(true);
			expect(resolvers).toHaveLength(2);
			resolvers[1]!("res-2");
			await Promise.resolve();
			await Promise.resolve();
			flush();
			expect(ctx.data.loading).toBe(false);
			expect(ctx.data()).toBe("res-2");

			// NaN key must settle to loading === false via Object.is rather than sticking true forever
			ctx.setKey(Number.NaN);
			flush();
			expect(ctx.data.loading).toBe(true);
			resolvers[2]!("res-nan");
			await Promise.resolve();
			await Promise.resolve();
			flush();
			expect(ctx.data.loading).toBe(false);
			expect(ctx.data()).toBe("res-nan");

			// mutate() clears loading immediately and supersedes in-flight fetch
			ctx.setKey("beta");
			flush();
			expect(ctx.data.loading).toBe(true);
			ctx.actions.mutate("mutated-beta");
			flush();
			expect(ctx.data.loading).toBe(false);
			expect(ctx.data()).toBe("mutated-beta");
			resolvers[3]!("stale-beta");
			await Promise.resolve();
			await Promise.resolve();
			flush();
			expect(ctx.data()).toBe("mutated-beta");
		} finally {
			ctx.dispose();
		}
	});

	test("[REQ-07][CTR-07] B6: stripTokenSpans leaves no stray trailing space when 2+ doc-filter tokens end a query", () => {
		const parsed = parseDocFilterTokens("DueDate status:open tag:lims");
		expect(parsed.statuses).toEqual(["open"]);
		expect(parsed.tags).toEqual(["lims"]);
		expect(parsed.text).toBe("DueDate");

		expect(parseDocFilterTokens("DueDate   status:open   tag:lims").text).toBe("DueDate");
		expect(parseDocFilterTokens("DueDate status:open tag:lims   ").text).toBe("DueDate");
		expect(parseDocFilterTokens("status:open tag:lims DueDate").text).toBe("DueDate");
		expect(parseDocFilterTokens("foo status:open tag:lims bar").text).toBe("foo bar");

		const resolved = resolveSearchQuery({
			rawQuery: "DueDate status:open tag:lims",
			regex: false,
			caseSensitive: false,
			wholeWord: false,
			scope: "docs",
		});
		expect(resolved.effectiveQuery).toBe("DueDate");
		expect(resolved.syntheticQuery).toBe(false);
		expect(stripTokenSpans("foo  bar ", [])).toBe("foo  bar ");
	});

	test("[REQ-14][CTR-06] B8: protectedMarkdownSpans protects YAML frontmatter after UTF-8 BOM or leading template header", () => {
		const bomDoc = "\uFEFF---\nstatus: draft\ntitle: status guide\n---\n\nBody status text.\n";
		const bomSpans = protectedMarkdownSpans(bomDoc);
		expect(bomSpans.get(1)?.length).toBe(1);
		expect(bomSpans.get(2)).toEqual([{ start: 0, end: 7 }]);
		expect(bomSpans.get(4)).toEqual([{ start: 0, end: 3 }]);
		const bomRep = replaceSafeInText(bomDoc, searchPattern("status", { wholeWord: true }), "state", false, {
			isMarkdown: true,
			safeDocs: true,
		});
		expect(bomRep.text).toContain("status: draft");
		expect(bomRep.text).toContain("title: state guide");
		expect(bomRep.text).toContain("Body state text.");
		expect(bomRep.skippedProtected).toBe(1);

		const tmplDoc = "<!-- template: spec -->\n---\nstatus: draft\ntitle: status guide\n---\n\nBody status text.\n";
		const tmplSpans = protectedMarkdownSpans(tmplDoc);
		expect(tmplSpans.get(2)).toEqual([{ start: 0, end: 3 }]);
		expect(tmplSpans.get(3)).toEqual([{ start: 0, end: 7 }]);
		expect(tmplSpans.get(5)).toEqual([{ start: 0, end: 3 }]);
		const tmplRep = replaceSafeInText(tmplDoc, searchPattern("status", { wholeWord: true }), "state", false, {
			isMarkdown: true,
			safeDocs: true,
		});
		expect(tmplRep.text).toContain("status: draft");
		expect(tmplRep.text).toContain("title: state guide");
		expect(tmplRep.text).toContain("Body state text.");
		expect(tmplRep.skippedProtected).toBe(1);
	});

	test("[REQ-05][KNOB-06] B10d & Q3: root .gitignore treats { and } literally, honors negation, keeps .git out, and stays root-only", async () => {
		const dir = fresh("b10-gitignore-braces");
		mkdirSync(join(dir, "sub"), { recursive: true });
		mkdirSync(join(dir, ".git"), { recursive: true });
		writeFileSync(join(dir, ".gitignore"), "item{a,b}.txt\n*.tmp\n!keep.tmp\n");
		// Q3: nested .gitignore is intentionally not parsed to keep scans fast.
		writeFileSync(join(dir, "sub", ".gitignore"), "nested.ssl\n");
		writeFileSync(join(dir, "item{a,b}.txt"), "BRACE_NEEDLE\n");
		writeFileSync(join(dir, "itema,b.txt"), "BRACE_NEEDLE\n");
		writeFileSync(join(dir, "drop.tmp"), "BRACE_NEEDLE\n");
		writeFileSync(join(dir, "keep.tmp"), "BRACE_NEEDLE\n");
		writeFileSync(join(dir, "sub", "nested.ssl"), "BRACE_NEEDLE\n");
		writeFileSync(join(dir, ".git", "config"), "BRACE_NEEDLE\n");

		const ws = new WorkspaceFiles(dir);
		try {
			const withExcl = await ws.searchScan("BRACE_NEEDLE", {});
			const rels = withExcl.hits.map((h) => h.path.slice(dir.length + 1).replace(/\\/g, "/")).sort();
			expect(rels).toEqual(["itema,b.txt", "keep.tmp", "sub/nested.ssl"]);

			const withoutExcl = await ws.searchScan("BRACE_NEEDLE", { useExcludes: false });
			const allRels = withoutExcl.hits.map((h) => h.path.slice(dir.length + 1).replace(/\\/g, "/")).sort();
			expect(allRels).toEqual(["drop.tmp", "itema,b.txt", "item{a,b}.txt", "keep.tmp", "sub/nested.ssl"]);
			// .git is ALWAYS excluded even when useExcludes is false
			expect(allRels.some((r) => r.startsWith(".git"))).toBe(false);
		} finally {
			ws.close();
		}
	});

	test("[REQ-04][REQ-05][REQ-18][CTR-05] C2-D1: nested multi-root exclude globs and nested root .gitignore are owned by the nested root (including Primary at index 1)", async () => {
		// Case A: Writable parent enclosing nested RO child root ("Frozen") with its own .gitignore
		const parentDir = fresh("c2-d1-parent");
		const nestedRoDir = join(parentDir, "sub", "nested-ro");
		mkdirSync(nestedRoDir, { recursive: true });
		const topFile = join(parentDir, "top.ssl");
		const insideFile = join(nestedRoDir, "inside.ssl");
		const secretFile = join(nestedRoDir, "secret.ssl");
		writeFileSync(topFile, "NEEDLE_C2D1 := 1;\n");
		writeFileSync(insideFile, "NEEDLE_C2D1 := 2;\n");
		writeFileSync(secretFile, "NEEDLE_C2D1 := 3;\n");
		writeFileSync(join(nestedRoDir, ".gitignore"), "secret.ssl\n");

		const wsA = WorkspaceCollection.fromFolders([
			{ path: parentDir, name: "Parent", primary: true },
			{ path: nestedRoDir, name: "Frozen", readOnly: true },
		]);
		try {
			// Excluding nested root alias must exclude ALL files owned by Frozen (parent must not scan them first).
			const exclFrozen = await wsA.searchScan("NEEDLE_C2D1", { exclude: "Frozen/**" });
			expect(exclFrozen.hits.map((h) => h.path)).toEqual([topFile]);

			// Default useExcludes: true must honor Frozen/.gitignore (secret.ssl excluded, inside.ssl & top.ssl found once).
			const defaultScan = await wsA.searchScan("NEEDLE_C2D1", { useExcludes: true });
			expect(defaultScan.hits.map((h) => h.path).sort()).toEqual([insideFile, topFile].sort());

			// useExcludes: false includes secret.ssl, still deduplicated (each file appears once).
			const allScan = await wsA.searchScan("NEEDLE_C2D1", { useExcludes: false });
			expect(allScan.hits.map((h) => h.path).sort()).toEqual([insideFile, secretFile, topFile].sort());

			// Including Frozen/** with useExcludes: true returns only non-ignored files in Frozen.
			const onlyFrozen = await wsA.searchScan("NEEDLE_C2D1", { include: "Frozen/**", useExcludes: true });
			expect(onlyFrozen.hits.map((h) => h.path)).toEqual([insideFile]);
		} finally {
			wsA.close();
		}

		// Case B: Read-Only parent enclosing Primary-at-index-1 nested child ("ChildPrimary") with its own .gitignore
		const roParentDir = fresh("c2-d1-roparent");
		const childPrimaryDir = join(roParentDir, "child-wr");
		mkdirSync(childPrimaryDir, { recursive: true });
		const rootFile = join(roParentDir, "root.ssl");
		const childFile = join(childPrimaryDir, "child.ssl");
		const ignoredChildFile = join(childPrimaryDir, "ignored.ssl");
		writeFileSync(rootFile, "NEEDLE_C2D1B := 1;\n");
		writeFileSync(childFile, "NEEDLE_C2D1B := 2;\n");
		writeFileSync(ignoredChildFile, "NEEDLE_C2D1B := 3;\n");
		writeFileSync(join(childPrimaryDir, ".gitignore"), "ignored.ssl\n");

		const wsB = WorkspaceCollection.fromFolders([
			{ path: roParentDir, name: "RoParent", readOnly: true },
			{ path: childPrimaryDir, name: "ChildPrimary", primary: true },
		]);
		try {
			const exclChild = await wsB.searchScan("NEEDLE_C2D1B", { exclude: "ChildPrimary/**" });
			expect(exclChild.hits.map((h) => h.path)).toEqual([rootFile]);

			const withGitignore = await wsB.searchScan("NEEDLE_C2D1B", { useExcludes: true });
			expect(withGitignore.hits.map((h) => h.path).sort()).toEqual([childFile, rootFile].sort());
		} finally {
			wsB.close();
		}
	});
});

// =============================================================================
// 2. Pairwise Matrix #1 (generated via pairwise.py — 8 rows covering 60/60 pairs)
//    Params: caseSensitive x wholeWord x regex x preserveCase x safeDocs x useExcludes
// =============================================================================

type Matrix1Row = {
	caseSensitive: boolean;
	wholeWord: boolean;
	regex: boolean;
	preserveCase: boolean;
	safeDocs: boolean;
	useExcludes: boolean;
};

// Exact 2-way covering array from pairwise.py (seed=0, 8 rows / 60 pairs / 64 exhaustive).
const MATRIX_1: readonly Matrix1Row[] = [
	{ caseSensitive: true, wholeWord: false, regex: false, preserveCase: false, safeDocs: true, useExcludes: true },
	{ caseSensitive: false, wholeWord: true, regex: true, preserveCase: true, safeDocs: false, useExcludes: false },
	{ caseSensitive: false, wholeWord: false, regex: false, preserveCase: true, safeDocs: true, useExcludes: false },
	{ caseSensitive: true, wholeWord: true, regex: true, preserveCase: false, safeDocs: false, useExcludes: true },
	{ caseSensitive: false, wholeWord: true, regex: false, preserveCase: false, safeDocs: false, useExcludes: false },
	{ caseSensitive: true, wholeWord: false, regex: true, preserveCase: true, safeDocs: true, useExcludes: true },
	{ caseSensitive: true, wholeWord: false, regex: true, preserveCase: true, safeDocs: false, useExcludes: false },
	{ caseSensitive: false, wholeWord: true, regex: true, preserveCase: true, safeDocs: true, useExcludes: true },
];

describe("Pairwise Matrix #1 — Search & Replace 6-knob interaction (8 rows / 60 pairs)", () => {
	for (const [idx, row] of MATRIX_1.entries()) {
		test(`[REQ-01][REQ-05][REQ-13][REQ-14][KNOB-01][KNOB-02][KNOB-06][KNOB-07] pairwise #1 row ${idx + 1}: ${JSON.stringify(row)}`, async () => {
			await withIsolatedDirs(`pw1-dirs-${idx}`, async () => {
				const root = fresh(`pw1-ws-${idx}`);
				mkdirSync(join(root, "dist"), { recursive: true });
				const mdPath = join(root, "note.md");
				const distPath = join(root, "dist", "gen.ssl");
				const mdContent = [
					"---",
					"status: open",
					"---",
					"",
					"Due due DUE DueDate [Due](docs/Due.md)",
					"",
				].join("\n");
				const distContent = "Due := DUE;\n";
				writeFileSync(mdPath, mdContent);
				writeFileSync(distPath, distContent);

				const backend = createBackend(host, root);
				try {
					await backend.ready;
					const query = row.regex ? "(Due)" : "Due";
					const replacement = row.regex ? "Target" : "target";
					const scanOpts: SearchOptions = {
						caseSensitive: row.caseSensitive,
						wholeWord: row.wholeWord,
						regex: row.regex,
						useExcludes: row.useExcludes,
					};
					const scan = await backend.api.searchScan(query, scanOpts, []);
					expect(scan.timedOut).toBe(false);

					// Verify useExcludes knob: dist/gen.ssl appears iff useExcludes === false
					const foundDist = scan.hits.some((h) => h.path === distPath);
					expect(foundDist).toBe(!row.useExcludes);

					// Verify caseSensitive & wholeWord match columns against an independent black-box truth table
					// for line 5: "Due due DUE DueDate [Due](docs/Due.md)" (1-based columns: 1, 5, 9, 13, 22, 32).
					const mdHits = scan.hits.filter((h) => h.path === mdPath);
					const expectedLine5Cols = row.caseSensitive
						? row.wholeWord
							? [1, 22, 32]
							: [1, 13, 22, 32]
						: row.wholeWord
							? [1, 5, 9, 22, 32]
							: [1, 5, 9, 13, 22, 32];
					expect(mdHits.map((h) => h.column)).toEqual(expectedLine5Cols);

					// Execute backend.replace with marks, safeDocs, and preserveCase
					const replaceOpts: SearchOptions = {
						...scanOpts,
						safeDocs: row.safeDocs,
						preserveCase: row.preserveCase,
						asSearched: scan.marks ?? {},
					};
					const res = await backend.api.replace(query, replacement, replaceOpts, [mdPath]);
					const updatedMd = readFileSync(mdPath, "utf8");

					// Verify Safe Docs link protection on ](docs/Due.md)
					if (row.safeDocs) {
						expect(updatedMd).toContain("](docs/Due.md)");
						expect(res[0]?.skippedProtected).toBeGreaterThanOrEqual(1);
					} else {
						expect(updatedMd).not.toContain("](docs/Due.md)");
					}

					// Verify Preserve Case on matched lowercase/UPPERCASE words when case-insensitive
					if (!row.caseSensitive && row.preserveCase) {
						expect(updatedMd).toContain("Target target TARGET");
					} else if (!row.caseSensitive && !row.preserveCase) {
						expect(updatedMd).toContain(`${replacement} ${replacement} ${replacement}`);
					}

					// Verify Whole Word leaves "DueDate" intact when wholeWord is true
					if (row.wholeWord) {
						expect(updatedMd).toContain("DueDate");
					} else {
						expect(updatedMd).not.toContain("DueDate");
					}

					// Verify local history snapshot kept before writing
					const hist = await backend.api.history(mdPath);
					expect(hist.length).toBeGreaterThanOrEqual(2);
				} finally {
					backend.dispose();
				}
			});
		});
	}
});

// =============================================================================
// 3. Core Pattern, Encoding, Limits, Error & RPC Contracts
// =============================================================================

describe("Core Pattern, Encoding, Boundaries, RPC & Failure Modes", () => {
	test("[REQ-01][CTR-01][ERR-01] searchPattern handles literal, regex, Unicode whole-word, fallback ASCII whole-word, and throws on invalid regex", () => {
		expect([...("Due DueDate Is_Due :RETURN café cafés").matchAll(searchPattern("Due", { wholeWord: true }))].map((m) => m[0])).toEqual(["Due"]);
		expect([...("café cafés").matchAll(searchPattern("café", { wholeWord: true }))].map((m) => m[0])).toEqual(["café"]);
		expect([...("a-b xa-b").matchAll(searchPattern("a\\-b", { regex: true, wholeWord: true }))].map((m) => m[0])).toEqual(["a-b"]);
		expect(() => searchPattern("([unclosed", { regex: true })).toThrow(SyntaxError);
		expect(() => searchPattern("([unclosed", { regex: true, wholeWord: true })).toThrow(SyntaxError);
		expect(() => searchPattern("[abc", { regex: true, wholeWord: true })).toThrow(SyntaxError);
		expect(() => searchPattern("foo\\", { regex: true, wholeWord: true })).toThrow(SyntaxError);
		expect(() => searchPattern("a)", { regex: true, wholeWord: true })).toThrow(SyntaxError);
	});

	test("[REQ-12][REQ-13][CTR-01] becomesFound, applyPreserveCase, replacementFor, replaceIn, and replaceFound cover groups, named groups, $$ and bounds", () => {
		const line = "DueDate := dueDate + DUEDATE;";
		const [m1] = matchesOn(line, withGroups(/(?<first>Due)(?<second>Date)/gi), "", true);
		expect(becomesFound(line, 0, m1!, "$<second>$<first> $$ $&", true)).toBe("DateDue $ DueDate");
		expect(becomesFound(line, 0, m1!, "target", false, true)).toBe("Target");
		expect(applyPreserveCase("DUE_DATE", "target_date")).toBe("TARGET_DATE");
		expect(applyPreserveCase("due-date", "Target-Date")).toBe("target-date");
		expect(applyPreserveCase("123", "Alpha")).toBe("Alpha");
		expect(replaceIn("a\r\nb\nc", "^", "> ", { regex: true })).toEqual({ text: "> a\r\n> b\n> c", count: 3 });
		// Invalid/overlapping hit bounds return null safely
		expect(replaceFound("abc", [{ line: 1, column: 2, length: 5 }], "x", false)).toBeNull();
		expect(replaceFound("abc", [{ line: 0, column: 1, length: 1 }], "x", false)).toBeNull();
	});

	test("[REQ-16][CTR-03][CTR-04][CTR-09][ERR-05][ERR-06][ERR-09][ERR-10] backend.replace preserves Windows-1252/UTF-16/CRLF/mode, refuses unencodable chars, skips binaries & >4 MiB, and aborts if historyKeep fails", async () => {
		await withIsolatedDirs("enc-mode-dirs", async ({ data }) => {
			const root = fresh("enc-mode-ws");
			const winPath = join(root, "legacy.sql");
			const utf16Path = join(root, "script16.ssl");
			const execPath = join(root, "run.sh");
			const binPath = join(root, "blob.bin");
			const imgPath = join(root, "pic.png");
			const bigPath = join(root, "huge.txt");

			const winOrig = "SELECT 'café' AS old_col;\r\n";
			const utf16Orig = 'sMsg := "old_val";\r\n';
			writeFileSync(winPath, encode(winOrig, "windows-1252"));
			writeFileSync(utf16Path, encode(utf16Orig, "utf-16le"));
			writeFileSync(execPath, "#!/bin/sh\necho old_val\n");
			if (process.platform !== "win32") chmodSync(execPath, 0o755);
			writeFileSync(binPath, Buffer.from([0x6f, 0x6c, 0x64, 0x00, 0x76, 0x61, 0x6c]));
			writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
			writeFileSync(bigPath, `old_val\n${"a".repeat(4 * 1024 * 1024 + 100)}`);

			const backend = createBackend(host, root);
			try {
				await backend.ready;
				const scan = await backend.api.searchScan("old_", {}, []);
				const scannedPaths = [...new Set(scan.hits.map((h) => h.path))].sort();
				expect(scannedPaths).toEqual([execPath, utf16Path, winPath].sort());

				// Replace across Windows-1252, UTF-16LE, executable script
				const ok = await backend.api.replace("old_", "new_", { asSearched: scan.marks }, [winPath, utf16Path, execPath]);
				expect(ok.map((r) => r.count)).toEqual([1, 1, 1]);
				// Windows-1252 encoding & CRLF preserved
				expect(Buffer.from(readFileSync(winPath)).equals(Buffer.from(encode("SELECT 'café' AS new_col;\r\n", "windows-1252")))).toBe(true);
				// UTF-16LE BOM & CRLF preserved
				expect(Buffer.from(readFileSync(utf16Path)).equals(Buffer.from(encode('sMsg := "new_val";\r\n', "utf-16le")))).toBe(true);
				// POSIX executable mode preserved
				if (process.platform !== "win32") expect(statSync(execPath).mode & 0o111).toBe(0o111);

				// ERR-10: Refuses writing emoji into Windows-1252 file, leaving bytes untouched & other files unaffected
				const beforeWin = Buffer.from(readFileSync(winPath));
				const encErr = await backend.api.replace("new_", "😀_", {}, [winPath, execPath]);
				expect(encErr[0]?.count).toBe(0);
				expect(encErr[0]?.error).toBeTruthy();
				expect(Buffer.from(readFileSync(winPath)).equals(beforeWin)).toBe(true);
				expect(encErr[1]?.count).toBe(1);

				// ERR-09: Binary, PNG image, and >4 MiB files are never corrupted
				expect(await backend.api.replace("old", "new", {}, [binPath, imgPath, bigPath])).toEqual([]);
			} finally {
				backend.dispose();
			}

			// ERR-06: History keep failure aborts replace without touching file
			// (Disposed previous backend first so Windows releases the SQLite handle before replacing data/history with a blocking file.)
			rmSync(join(data, "history"), { recursive: true, force: true });
			mkdirSync(data, { recursive: true });
			writeFileSync(join(data, "history"), "blocker-file\n");
			const backend2 = createBackend(host, root);
			try {
				await backend2.ready;
				const beforeUtf16 = Buffer.from(readFileSync(utf16Path));
				const histErr = await backend2.api.replace("new_val", "later_val", {}, [utf16Path]);
				expect(histErr[0]?.count).toBe(0);
				expect(histErr[0]?.error).toBeTruthy();
				expect(Buffer.from(readFileSync(utf16Path)).equals(beforeUtf16)).toBe(true);
			} finally {
				backend2.dispose();
			}
		});
	});

	test("[REQ-18][CTR-05][ERR-02][ERR-03][ERR-08] multi-root dedup (nested roots), RO replace refusal, SEARCH_LIMIT cap, and timeout budget", async () => {
		await withIsolatedDirs("multi-ro-dirs", async () => {
			const parentDir = fresh("multi-parent");
			const nestedRoDir = join(parentDir, "readonly-lib");
			mkdirSync(nestedRoDir, { recursive: true });
			const writableFile = join(parentDir, "active.ssl");
			const roFile = join(nestedRoDir, "shared.ssl");
			writeFileSync(writableFile, "TOKEN_M := 1;\n");
			writeFileSync(roFile, "TOKEN_M := 2;\n");

			const backend = createBackend(host, parentDir);
			try {
				await backend.ready;
				await backend.api.addWorkspaceFolder(nestedRoDir, { name: "SharedLib", readOnly: true });

				// Deduplicates nested root file so shared.ssl appears once, not twice
				const scan = await backend.api.searchScan("TOKEN_M", {}, []);
				expect(scan.hits.map((h) => h.path).sort()).toEqual([roFile, writableFile].sort());

				// Backend replace refuses RO target while succeeding on writable target
				const rep = await backend.api.replace("TOKEN_M", "TOKEN_X", { asSearched: scan.marks }, [writableFile, roFile]);
				expect(rep.find((r) => r.path === writableFile)?.count).toBe(1);
				expect(rep.find((r) => r.path === roFile)?.count).toBe(0);
				expect(rep.find((r) => r.path === roFile)?.error).toMatch(/read-only/i);
				expect(readFileSync(roFile, "utf8")).toBe("TOKEN_M := 2;\n");

				// Multi-root ERR-02 (>=2000 match cap across 2 roots) and ERR-03 (timeout budget across 2 roots)
				const capRoot2 = fresh("multi-cap-root2");
				const capA = join(parentDir, "many-a.ssl");
				const capB = join(capRoot2, "many-b.ssl");
				writeFileSync(capA, Array.from({ length: 1200 }, (_, i) => `HIT_CAP_${i}`).join("\n") + "\n");
				writeFileSync(capB, Array.from({ length: 1200 }, (_, i) => `HIT_CAP_${i}`).join("\n") + "\n");
				await backend.api.addWorkspaceFolder(capRoot2, { name: "CapRoot2" });

				const capped = await backend.api.searchScan("HIT_CAP_", {}, []);
				expect(capped.hits.length).toBe(SEARCH_LIMIT);
				expect(capped.hits.some((h) => h.path === capA)).toBe(true);
				expect(capped.hits.some((h) => h.path === capB)).toBe(true);
				expect(searchShortfall({ hits: capped.hits.length, limit: SEARCH_LIMIT, truncated: false, timedOut: capped.timedOut })).toBe("limit");

				const prevTimeout = WorkspaceFiles.searchTimeoutMs;
				WorkspaceFiles.searchTimeoutMs = 0;
				try {
					const timed = await backend.api.searchScan("HIT_CAP_", {}, []);
					expect(timed.timedOut).toBe(true);
					expect(searchShortfall({ hits: timed.hits.length, limit: SEARCH_LIMIT, truncated: false, timedOut: timed.timedOut })).toBe("time");
				} finally {
					WorkspaceFiles.searchTimeoutMs = prevTimeout;
				}

				// Shortfall helpers cover both limit (>=2000) and timeout
				expect(searchShortfall({ hits: SEARCH_LIMIT, limit: SEARCH_LIMIT, truncated: false, timedOut: false })).toBe("limit");
				expect(shortfallBlocksReplace("limit", SEARCH_LIMIT)).toContain(String(SEARCH_LIMIT));
				expect(searchShortfall({ hits: 5, limit: SEARCH_LIMIT, truncated: false, timedOut: true })).toBe("time");
				expect(shortfallBlocksReplace("time", SEARCH_LIMIT)).toContain("ran out of time");
				expect(shortfallCount("time", "5 results", 5, SEARCH_LIMIT)).toContain("ran out of time");
				expect(timedOutEmpty("TOKEN_M")).toContain("did not get to every file");

				// Constants contract [KNOB-12]
				expect(SEARCH_LIMIT).toBe(2000);
				expect(SEARCH_LINE_WINDOW).toBe(400);
				expect(REGEX_MAX_LINE_LENGTH).toBe(20_000);
				expect(SEARCH_MAX_TEXT).toBe(4 * 1024 * 1024);
				expect(SEARCH_OPEN_BATCH).toBe(8 * 1024 * 1024);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-09][REQ-10][REQ-15][CTR-07][ERR-04][ERR-07] searchLines & searchPattern pure contracts (breadcrumbs, tree, F4 stepping, drift & RO notes)", () => {
		expect(folderScope("docs\\specs")).toEqual({ include: folderPattern("docs/specs"), exclude: "" });
		expect(searchedWords("sDue", { regex: true, caseSensitive: true, wholeWord: true })).toContain("regular expression");
		expect(replaceQuestion({ query: "sDue", replacement: "sTarget", matches: 2, files: 1, safeDocs: true })).toContain("Safe docs");
		expect(replacePreviewTitle({ query: "sDue", replacement: "", matches: 1, files: 1 })).toContain("becomes nothing");
		expect(searchBoxMoved("old", "new")).toContain("search box holds another text");
		expect(searchScopeMoved({ choosing: false, include: "", exclude: "" }, { choosing: true, include: "src/**", exclude: "" })).toContain("files to include or exclude");
		expect(searchScopeMoved({ choosing: false, include: "", exclude: "" }, { choosing: true, include: "  ", exclude: "" })).toBe("");
		expect(formatReadOnlySkipNote(0)).toBe("");
		expect(formatReadOnlySkipNote(1, "sentence")).toBe("1 read-only file will be skipped.");
		expect(formatReadOnlySkipNote(3, "detail")).toBe("3 read-only files skipped");
		expect(changedSinceSearch(["Rule.ssl"])).toContain("Rule.ssl");

		// Windowing, segments & markedColumns lockstep
		const longLine = `${"x".repeat(450)}FINDME${"y".repeat(200)}`;
		const win = excerptForMatch(longLine, 451, 6);
		const [lineHit] = byLine([{ path: "/w/a.ssl", line: 1, column: 451, length: 6, text: win.text, textOffset: win.textOffset }]);
		const parts = segments(lineHit!, 14, 40);
		expect(parts.filter((p) => p.match).length).toBe(markedColumns(lineHit!).length);

		// Tree, trail, split, stepping & pruning
		expect(splitResultPath("App/src/Rule.ssl")).toEqual({ name: "Rule.ssl", dir: "App/src" });
		expect(formatPlaceTrail(["Title", "Section", "Sub"], { dropRootTitle: true })).toBe("Section › Sub");
		const tree = buildSearchTree([
			{ path: "/w/src/a/One.ssl", relPath: "src/a/One.ssl", matchCount: 2, lines: [lineHit!] },
		]);
		expect(collectTreeFolderKeys(tree)).toEqual(["dir:src/a"]);
		expect(stepResultKey(["a:1", "b:2"], "b:2", 1)).toBe("a:1");
		expect(shouldLetSearchHandleAltKey({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: "r" }, true)).toBe(true);
		expect(shouldLetSearchHandleAltKey({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: "r" }, false)).toBe(false);
		expect(shouldLetSearchHandleAltKey({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: "f" }, true)).toBe(false);

		const pruned = pruneSearchHitsToWorkspace(
			[
				{ path: "/ws/app/a.ssl", line: 1, column: 1, length: 3, text: "foo" },
				{ path: "/ws/removed/b.ssl", line: 1, column: 1, length: 3, text: "foo" },
			],
			{ "/ws/app/a.ssl": "m1", "/ws/removed/b.ssl": "m2" },
			(p) => p.startsWith("/ws/app/"),
		);
		expect(pruned.pruned).toBe(true);
		expect(pruned.hits.map((h) => h.path)).toEqual(["/ws/app/a.ssl"]);
		expect(pruned.marks).toEqual({ "/ws/app/a.ssl": "m1" });

		// Plan breadcrumb & invalid .plan.json block
		const plan = '{\n  "version": 1,\n  "title": "Due",\n  "groups": [],\n  "nodes": [{ "id": "n1", "kind": "step", "text": "Check" }],\n  "edges": []\n}\n';
		expect(planLineBreadcrumb(plan, 3)).toBe("Plan › title");
		const broken = replaceSearched(plan, textMark(plan), [{ line: 3, column: 13, length: 3 }], 'Bad"Quote', false, { json: true });
		expect(broken?.invalidJson).toBe(true);
		expect(broken?.count).toBe(0);

		// openBatches splits oversized payloads cleanly
		const batches = openBatches(
			[
				{ path: "a", text: "x".repeat(60) },
				{ path: "b", text: "y".repeat(60) },
			],
			100,
		);
		expect(batches).toHaveLength(2);
		expect(batches[0]!.map((o) => o.path)).toEqual(["a", "b"]);
		expect(batches[1]!.map((o) => o.path)).toEqual(["b"]);

		// overlapsProtectedSpan blocks zero-length match at boundary
		expect(overlapsProtectedSpan(4, 0, [{ start: 0, end: 3 }])).toBe(true);
	});
});

// =============================================================================
// 4. Seeded State-Machine Test #1: createAsyncQuery (80 deterministic steps)
// =============================================================================

describe("State-Machine #1 — createAsyncQuery 80-step seeded concurrency & cancellation oracle", () => {
	test("[CTR-08][STATE-08] 80-step seeded sequence of source swaps, false/null cycles, out-of-order resolves/rejects, refetch, and mutate", async () => {
		const SEED = 20261203;
		const next = makeRng(SEED);
		const pending: { id: number; key: string; resolve: (v: string) => void; reject: (e: Error) => void }[] = [];
		let fetchSeq = 0;

		const ctx = createRoot((dispose) => {
			const [src, setSrc] = createSignal<string | false | null | undefined>(false);
			const [data, actions] = createAsyncQuery(src, (k) => {
				const id = ++fetchSeq;
				if (k === "sync-throw") throw new Error("sync boom");
				return new Promise<string>((resolve, reject) => {
					pending.push({ id, key: k, resolve, reject });
				});
			});
			return { src, setSrc, data, actions, dispose };
		});

		// Oracle tracking latest active request id & expected state
		let latestReqId = 0;
		let expectedKey: string | false | null | undefined = false;
		let expectedLoading = false;
		let expectedValue: string | undefined = undefined;
		let expectedError = false;
		const keys = ["k1", "k2", "k3", "sync-throw", false, null, undefined] as const;

		try {
			flush();
			for (let step = 0; step < 80; step++) {
				const op = Math.floor(next() * 5);
				if (op === 0 || pending.length === 0 && op < 3) {
					// Change source
					const nextKey = keys[Math.floor(next() * keys.length)]!;
					const changed = !Object.is(nextKey, expectedKey);
					expectedKey = nextKey;
					ctx.setSrc(nextKey);
					flush();
					if (changed) {
						if (nextKey === false || nextKey === null || nextKey === undefined) {
							latestReqId = -1;
							expectedLoading = false;
							expectedValue = undefined;
							expectedError = false;
						} else if (nextKey === "sync-throw") {
							latestReqId = fetchSeq;
							expectedLoading = false;
							expectedValue = undefined;
							expectedError = true;
						} else {
							latestReqId = fetchSeq;
							expectedLoading = true;
							expectedError = false;
						}
					}
				} else if (op === 1) {
					// Refetch
					ctx.actions.refetch();
					flush();
					if (expectedKey !== false && expectedKey !== null && expectedKey !== undefined) {
						if (expectedKey === "sync-throw") {
							latestReqId = fetchSeq;
							expectedLoading = false;
							expectedValue = undefined;
							expectedError = true;
						} else {
							latestReqId = fetchSeq;
							expectedLoading = true;
							expectedError = false;
						}
					}
				} else if (op === 2) {
					// Mutate
					const mv = `manual-${step}`;
					ctx.actions.mutate(mv);
					flush();
					latestReqId = -1;
					expectedLoading = false;
					expectedValue = mv;
					expectedError = false;
				} else if (pending.length > 0) {
					// Resolve or reject an arbitrary (possibly stale!) in-flight promise
					const pickIdx = Math.floor(next() * pending.length);
					const [req] = pending.splice(pickIdx, 1);
					const shouldReject = op === 4;
					if (shouldReject) req!.reject(new Error(`err-${req!.id}`));
					else req!.resolve(`val-${req!.key}-${req!.id}`);
					await Promise.resolve();
					await Promise.resolve();
					flush();
					if (req!.id === latestReqId) {
						expectedLoading = false;
						if (shouldReject) {
							expectedValue = undefined;
							expectedError = true;
						} else {
							expectedValue = `val-${req!.key}-${req!.id}`;
							expectedError = false;
						}
					}
				}

				expect(ctx.data.loading, `seed=${SEED} step=${step} loading`).toBe(expectedLoading);
				expect(ctx.data(), `seed=${SEED} step=${step} value`).toBe(expectedValue);
				expect(Boolean(ctx.data.error), `seed=${SEED} step=${step} error`).toBe(expectedError);
			}
		} finally {
			ctx.dispose();
		}
	});
});

// =============================================================================
// 5. Seeded State-Machine Test #2: Backend Search/Replace/External-Edit/RO/History (100 steps)
// =============================================================================

describe("State-Machine #2 — Backend Search, Replace, External Edit, RO & History 100-step oracle", () => {
	test("[REQ-01][REQ-16][REQ-18][CTR-03][CTR-04][STATE-06][ERR-05][ERR-08] 100-step seeded backend oracle preserves marks, history, and RO immutability", async () => {
		const SEED = 900142;
		const next = makeRng(SEED);
		await withIsolatedDirs("fsm2-dirs", async () => {
			const wRoot = fresh("fsm2-writable");
			const roRoot = fresh("fsm2-readonly");
			const f1 = join(wRoot, "a.ssl");
			const f2 = join(wRoot, "b.md");
			const fRo = join(roRoot, "locked.ssl");
			const roOrig = "alpha := alpha;\n";
			writeFileSync(f1, "alpha := 1;\nalpha := 2;\n");
			writeFileSync(f2, "---\nalpha: keep\n---\n\nalpha [alpha](alpha.md)\n");
			writeFileSync(fRo, roOrig);

			const backend = createBackend(host, wRoot);
			try {
				await backend.ready;
				await backend.api.addWorkspaceFolder(roRoot, { name: "Locked", readOnly: true });

				let lastScan = await backend.api.searchScan("alpha", {}, []);
				let lastQuery = "alpha";
				let replacedCount = 0;
				let externalStaleCaught = 0;

				for (let step = 0; step < 100; step++) {
					const action = Math.floor(next() * 5);
					if (action === 0) {
						// Re-scan for alpha or beta
						lastQuery = next() < 0.5 ? "alpha" : "beta";
						lastScan = await backend.api.searchScan(lastQuery, {}, []);
						expect(lastScan.timedOut).toBe(false);
					} else if (action === 1) {
						// Mutate f1 externally so mark becomes stale
						const before = readFileSync(f1, "utf8");
						writeFileSync(f1, `/* ext ${step} */\n${before}`);
					} else if (action === 2) {
						// Attempt replace across writable + RO files with lastScan.marks
						const rep = lastQuery === "alpha" ? "beta" : "alpha";
						const curF1 = readFileSync(f1, "utf8");
						const f1MatchesMark = lastScan.marks?.[f1] === textMark(curF1);
						const results = await backend.api.replace(
							lastQuery,
							rep,
							{ asSearched: lastScan.marks ?? {}, safeDocs: true },
							[f1, f2, fRo],
						);
						const r1 = results.find((r) => r.path === f1);
						const rRo = results.find((r) => r.path === fRo);
						if (!f1MatchesMark) {
							expect(r1?.changed, `seed=${SEED} step=${step} stale mark must be refused`).toBe(true);
							expect(readFileSync(f1, "utf8")).toBe(curF1);
							externalStaleCaught++;
						} else if (r1 && r1.count > 0) {
							replacedCount += r1.count;
						}
						// Read-only file must ALWAYS be refused and remain byte-identical
						expect(rRo?.error).toMatch(/read-only/i);
						expect(readFileSync(fRo, "utf8")).toBe(roOrig);
						// Safe Docs must ALWAYS keep YAML key `alpha:` and link target `(alpha.md)` intact
						const curF2 = readFileSync(f2, "utf8");
						expect(curF2).toContain("alpha: keep");
						expect(curF2).toContain("(alpha.md)");
					} else if (action === 3) {
						// Partial-line replace on an actual matched line in f1 after fresh scan
						const freshScan = await backend.api.searchScan(lastQuery, {}, []);
						const f1Hit = freshScan.hits.find((h) => h.path === f1);
						if (f1Hit) {
							const rep = lastQuery === "alpha" ? "beta" : "alpha";
							const partial = await backend.api.replace(
								lastQuery,
								rep,
								{ asSearched: freshScan.marks ?? {}, linesByPath: { [f1]: [f1Hit.line] } },
								[f1],
							);
							if (partial[0]?.count) replacedCount += partial[0].count;
						}
					} else {
						// Scan with unsaved open buffer overriding f1 on disk
						const openText = `/* dirty ${step} */\nalpha := 99;\n`;
						const dirtyScan = await backend.api.searchScan("alpha", {}, [{ path: f1, text: openText }]);
						expect(dirtyScan.marks?.[f1]).toBe(textMark(openText));
						expect(dirtyScan.hits.some((h) => h.path === f1 && h.line === 2)).toBe(true);
					}
				}

				expect(externalStaleCaught).toBeGreaterThan(0);
				expect(replacedCount).toBeGreaterThan(0);
				// History must have recorded snapshots on writable files
				const hist1 = await backend.api.history(f1);
				expect(hist1.length).toBeGreaterThan(0);
			} finally {
				backend.dispose();
			}
		});
	});
});
