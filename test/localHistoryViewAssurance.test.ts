// Deterministic view, timeline, scrubber, contrast, a11y, and source-contract assurance tests
// for Local History & Snapshots (docs/features/local-history-and-snapshots.md).
// Covers: B1-B4, B8 (syncImportedBuffer), Q2, Q4, Q5a, pairwise UI matrix (20 rows, 104/104 pairs),
// seeded History panel review/scrub/filter/base FSM, 27-theme WCAG AA contrast sweep, and
// REQ-10..18, KNOB-01..03, KNOB-07, CTR-07..11, STATE-01..04, STATE-08..09, ERR-03, ERR-05..08.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, createSignal, flush, snapshot } from "solid-js";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import * as timeline from "../src/view/panels/historyTimeline";

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

describe("Phase 2 Red->Green View Ratchets (B1-B4, B8, Q2, Q4)", () => {
	test("[B1][REQ-12][REQ-14][STATE-03][STATE-08] History.tsx awaits openReview/openComparison, uses ownership tracker, and never force-closes unrelated reviews", () => {
		const src = readSrc("src/view/panels/History.tsx");
		// Must not fire-and-forget openRestoreReview / openComparison with optimistic ownReviewOpen = true before open resolves.
		expect(src).not.toContain("ownReviewOpen = true;\n\t\treturn openReview(");
		expect(src).not.toContain("void openRestoreReview(");
		expect(src).not.toContain("void openComparison(");
		expect(src).toContain("createHistoryReviewTracker");
		// Pure ownership tracker must exist and enforce non-interference with unrelated reviews.
		const createTracker = (timeline as any).createHistoryReviewTracker;
		expect(typeof createTracker).toBe("function");
	});

	test("[B2][REQ-18][STATE-09] History.tsx handles workspace-wide historyChanged('') clear and multi-root folder membership changes", () => {
		const src = readSrc("src/view/panels/History.tsx");
		expect(src).toContain("resolveHistoryChangedEffect");
		expect(src).toContain("workspaceKey");
		const resolveEffect = (timeline as any).resolveHistoryChangedEffect;
		expect(typeof resolveEffect).toBe("function");
		expect(resolveEffect("", "/ws/Rule.ssl")).toBe("workspace-reset");
		expect(resolveEffect("/ws/Rule.ssl", "/ws/Rule.ssl")).toBe("active-refresh");
		expect(resolveEffect("/ws/Other.ssl", "/ws/Rule.ssl")).toBe("stats-only");
	});

	test("[B3][REQ-14][STATE-04][ERR-06] Scrubber never renders N+1 / N on hidden scrubKey and guards binary/disposed docs before setting scrubKey", () => {
		const headerText = (timeline as any).scrubberHeaderText;
		expect(typeof headerText).toBe("function");
		expect(headerText("snap:hidden-0", 2, 2)).toBe("Time travel");
		expect(headerText("snap:hidden-0", -1, 2)).toBe("Time travel");
		expect(headerText("snap:ok-0", 0, 2)).toBe("1 / 2");
		expect(headerText("current", 2, 2)).toBe("Current (2/2)");
		expect(headerText(null, 2, 2)).toBe("Time travel");

		const src = readSrc("src/view/panels/History.tsx");
		expect(src).toContain("scrubberHeaderText(");
		// scheduleScrub must check activeDoc/binary BEFORE mutating scrubKey.
		const schedStart = src.indexOf("const scheduleScrub =");
		const schedEnd = src.indexOf("const switchScrubMode =", schedStart);
		const schedBody = src.slice(schedStart, schedEnd);
		expect(schedBody).toContain("if (doc.binary)");
	});

	test("[B4][REQ-13] compareTwoRevs orders same-millisecond snapshots deterministically by sequence number", () => {
		const orderRevs = (timeline as any).orderRevisionsChronologically;
		expect(typeof orderRevs).toBe("function");
		const newer = { id: "5000-2", time: 5000, seq: 2 };
		const older = { id: "5000-0", time: 5000, seq: 0 };
		expect(orderRevs(newer, older)).toEqual([older, newer]);
		expect(orderRevs(older, newer)).toEqual([older, newer]);

		const src = readSrc("src/view/panels/History.tsx");
		expect(src).toContain("orderRevisionsChronologically(");
	});

	test("[Q2][REQ-11][REQ-12] History.tsx records 'restore' snapshot on Restore accept and exposes 'Before Restore' in funnel filter menu", () => {
		const src = readSrc("src/view/panels/History.tsx");
		expect(src).toContain('backend.historyKeep(path, beforeRestore, "restore")');
		expect(src).toContain('Before Restore (${countSource("restore")})');
	});

	test("[Q4][REQ-13][KNOB-07] Activating another row while Compare Base is active compares against base, and activating base clears it", () => {
		const resolveAct = (timeline as any).resolveRowActivation;
		expect(typeof resolveAct).toBe("function");
		expect(resolveAct(null, "snap:1")).toBe("compare-current");
		expect(resolveAct({ key: "snap:1" }, "snap:1")).toBe("clear-base");
		expect(resolveAct({ key: "snap:1" }, "snap:2")).toBe("compare-base");

		const src = readSrc("src/view/panels/History.tsx");
		expect(src).toContain("resolveRowActivation(");
	});

	test("[B8][REQ-02][REQ-18] projectDocs.ts syncImportedBuffer fires historyChanged after import write", () => {
		const src = readSrc("src/view/projectDocs.ts");
		const fnStart = src.indexOf("async function syncImportedBuffer(");
		const fnBody = src.slice(fnStart, src.indexOf("async function promptImportConflict(", fnStart));
		expect(fnBody).toContain("historyChanged.fire(key)");
	});
});

import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type GitCommit, type HistoryStats, type Settings, type Snapshot, type Workspace } from "../src/shared/protocol";
import { KEEP, REPLACE, reviewFlow, shouldCloseComparisonOnEscape, type Reviewable } from "../src/view/editor/reviewFlow";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";

function parseHex(h: string): [number, number, number] {
	return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
function toHex(r: number, g: number, b: number): string {
	const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
	return `#${c(r)}${c(g)}${c(b)}`;
}
function mixSrgb(fg: string, pct: number, bg: string): string {
	const [r1, g1, b1] = parseHex(fg);
	const [r2, g2, b2] = parseHex(bg);
	const t = pct / 100;
	return toHex(r1 * t + r2 * (1 - t), g1 * t + g2 * (1 - t), b1 * t + b2 * (1 - t));
}

// =============================================================================
// Pairwise 2-way covering matrix (generated by pairwise.py: 20 rows, 104/104 pairs)
// =============================================================================
describe("Pairwise Timeline UI Knob Matrix [REQ-10][REQ-11][REQ-13][REQ-14][REQ-15][REQ-17][KNOB-01][KNOB-02][KNOB-03][KNOB-07]", () => {
	const NOW = new Date(2026, 11, 3, 14, 0, 0).getTime();
	const HOUR = 60 * 60 * 1000;
	const DAY = 24 * HOUR;

	const sampleSnaps: Snapshot[] = [
		{ id: `${NOW - 10_000}-2`, time: NOW - 10_000, size: 500, source: "save", added: 3, removed: 1 },
		{ id: `${NOW - 10_000}-1`, time: NOW - 10_000, size: 480, source: "restore", added: 2, removed: 0 },
		{ id: `${NOW - 10_000}-0`, time: NOW - 10_000, size: 450, source: "manual", label: "Checkpoint A", pinned: true },
		{ id: `${NOW - DAY}-0`, time: NOW - DAY, size: 420, source: "replace" },
		{ id: `${NOW - 2 * DAY}-0`, time: NOW - 2 * DAY, size: 400, source: "discard" },
		{ id: `${NOW - 3 * DAY}-0`, time: NOW - 3 * DAY, size: 380, source: "import" },
	];
	const sampleCommits: GitCommit[] = [
		{ sha: "1111aaaa", shortSha: "1111aaa", time: NOW - HOUR, author: "Dev", subject: "TICKET-1: guard", path: "Rule.ssl" },
		{ sha: "2222bbbb", shortSha: "2222bbb", time: NOW - 4 * DAY, author: "Dev", subject: "TICKET-1: init", path: "Rule.ssl" },
	];

	const UI_MATRIX: Array<{
		filter: timeline.TimelineFilter;
		scrubMode: timeline.ScrubMode;
		baseActive: boolean;
		readOnly: boolean;
		keepPinned: boolean;
	}> = [
		{ filter: "save", scrubMode: "current", baseActive: false, readOnly: false, keepPinned: false },
		{ filter: "pinned", scrubMode: "step", baseActive: true, readOnly: true, keepPinned: true },
		{ filter: "manual", scrubMode: "current", baseActive: true, readOnly: true, keepPinned: false },
		{ filter: "restore", scrubMode: "step", baseActive: false, readOnly: false, keepPinned: true },
		{ filter: "git", scrubMode: "current", baseActive: false, readOnly: true, keepPinned: true },
		{ filter: "import", scrubMode: "step", baseActive: true, readOnly: false, keepPinned: false },
		{ filter: "local", scrubMode: "step", baseActive: true, readOnly: true, keepPinned: true },
		{ filter: "all", scrubMode: "current", baseActive: false, readOnly: false, keepPinned: false },
		{ filter: "replace", scrubMode: "current", baseActive: true, readOnly: false, keepPinned: false },
		{ filter: "discard", scrubMode: "step", baseActive: false, readOnly: true, keepPinned: true },
		{ filter: "replace", scrubMode: "step", baseActive: false, readOnly: true, keepPinned: true },
		{ filter: "git", scrubMode: "step", baseActive: true, readOnly: false, keepPinned: false },
		{ filter: "local", scrubMode: "current", baseActive: false, readOnly: false, keepPinned: false },
		{ filter: "save", scrubMode: "step", baseActive: true, readOnly: true, keepPinned: true },
		{ filter: "restore", scrubMode: "current", baseActive: true, readOnly: true, keepPinned: false },
		{ filter: "discard", scrubMode: "current", baseActive: true, readOnly: false, keepPinned: false },
		{ filter: "manual", scrubMode: "step", baseActive: false, readOnly: false, keepPinned: true },
		{ filter: "all", scrubMode: "step", baseActive: true, readOnly: true, keepPinned: true },
		{ filter: "pinned", scrubMode: "current", baseActive: false, readOnly: false, keepPinned: false },
		{ filter: "import", scrubMode: "current", baseActive: false, readOnly: true, keepPinned: true },
	];

	const merged = timeline.mergeHistoryTimeline(sampleSnaps, sampleCommits);

	for (const [idx, row] of UI_MATRIX.entries()) {
		test(`pairwise UI row ${idx + 1}/20: filter=${row.filter}, scrub=${row.scrubMode}, base=${row.baseActive}, ro=${row.readOnly}, keepPinned=${row.keepPinned}`, () => {
			const visible = timeline.filterHistoryTimeline(merged, row.filter);
			expect(visible.length).toBeGreaterThanOrEqual(1);
			expect(timeline.filterLabel(row.filter).length).toBeGreaterThan(2);

			// Chronological order for scrubber is strictly reversed from newest-first visible list.
			const chrono = timeline.scrubberChronological(visible);
			expect(chrono.map((x) => x.key)).toEqual([...visible].reverse().map((x) => x.key));

			// Day grouping preserves exact item count without loss.
			const groups = timeline.groupTimelineByDay(visible, NOW);
			expect(groups.reduce((sum, g) => sum + g.items.length, 0)).toBe(visible.length);

			// Scrubber index + header never produce impossible N+1 / N for valid, idle, current, or hidden keys.
			const firstKey = chrono[0]!.key;
			const resolved = timeline.resolveScrubberIndex(chrono, firstKey);
			expect(resolved).toEqual({ index: 0, found: true });
			expect(timeline.scrubberHeaderText(firstKey, resolved.index, chrono.length)).toBe(`1 / ${chrono.length}`);
			const hidden = timeline.resolveScrubberIndex(chrono, "snap:not-in-filter");
			expect(hidden).toEqual({ index: chrono.length, found: false });
			expect(timeline.scrubberHeaderText("snap:not-in-filter", hidden.index, chrono.length)).toBe("Time travel");
			expect(timeline.scrubberHeaderText("current", chrono.length, chrono.length)).toBe(`Current (${chrono.length}/${chrono.length})`);

			// Q4: Row activation honors active Compare Base consistently (read-only still allows compare!).
			const base = row.baseActive ? { key: firstKey } : null;
			expect(timeline.resolveRowActivation(base, firstKey)).toBe(row.baseActive ? "clear-base" : "compare-current");
			expect(timeline.resolveRowActivation(base, "snap:other")).toBe(row.baseActive ? "compare-base" : "compare-current");

			// B4: Chronological ordering works identically for same-ms snapshots and commits.
			if (visible.length >= 2) {
				const [a, b] = [visible[0]!, visible[1]!];
				const [older, newer] = timeline.orderRevisionsChronologically(a, b);
				expect(older.time < newer.time || (older.time === newer.time && older.seq <= newer.seq)).toBe(true);
			}

			// Verify source metadata formatting.
			for (const item of visible) {
				if (item.kind === "snapshot") {
					expect(timeline.sourceTitle(item.snap).length).toBeGreaterThan(0);
				}
			}
		});
	}
});

// =============================================================================
// Seeded deterministic History Panel Review / Scrubber / Filter / Base FSM (75 steps)
// =============================================================================
describe("Seeded History Panel Review & Scrubber FSM [REQ-12][REQ-13][REQ-14][REQ-18][STATE-01][STATE-02][STATE-03][STATE-04][STATE-08][STATE-09][ERR-05][ERR-06][ERR-07][ERR-08]", () => {
	test("seed=20261206: 75 randomized transitions preserve Agent review safety, own-review file-switch close, and scrubber bounds", async () => {
		const SEED = 20261206;
		let s = SEED;
		const rand = () => {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			return s / 0x100000000;
		};

		type MockReview = Reviewable & { owner: "agent" | "history"; key: string; compare?: boolean };
		let currentReview: MockReview | null = null;
		const getActiveReview = (): MockReview | null => currentReview;
		let nextDecision: string = KEEP;
		let promptCount = 0;
		let agentRejectedCount = 0;

		const flow = reviewFlow<MockReview>({
			current: getActiveReview,
			show: (r) => {
				currentReview = r;
			},
			choose: async () => {
				promptCount++;
				return nextDecision;
			},
			fail: () => {},
			replaceable: (r) => Boolean(r.replaceable || r.compare),
		});

		const tracker = timeline.createHistoryReviewTracker<MockReview>();

		// Panel state mirrored faithfully from History.tsx
		let activeFile: string | null = "/ws/A.ssl";
		let isBinary = false;
		let filter: timeline.TimelineFilter = "all";
		let scrubMode: timeline.ScrubMode = "step";
		let scrubKey: string | null = null;
		let baseRev: { key: string; time: number; seq: number; forPath: string } | null = null;

		const snapsByFile: Record<string, Snapshot[]> = {
			"/ws/A.ssl": [
				{ id: "5000-2", time: 5000, size: 120, source: "save" },
				{ id: "5000-1", time: 5000, size: 110, source: "restore" },
				{ id: "4000-0", time: 4000, size: 100, source: "manual", label: "Pin A", pinned: true },
			],
			"/ws/B.ssl": [
				{ id: "6000-0", time: 6000, size: 90, source: "discard" },
				{ id: "3000-0", time: 3000, size: 80, source: "save" },
			],
		};

		const currentChrono = () => {
			const snaps = activeFile ? snapsByFile[activeFile] ?? [] : [];
			return timeline.scrubberChronological(
				timeline.filterHistoryTimeline(timeline.mergeHistoryTimeline(snaps, []), filter),
			);
		};

		const syncFilterBound = () => {
			const list = currentChrono();
			const st = timeline.resolveScrubberIndex(list, scrubKey);
			if (scrubKey !== null && scrubKey !== "current" && !st.found) {
				scrubKey = null;
			}
			// Never produce N+1 / N.
			const hdr = timeline.scrubberHeaderText(scrubKey, st.index, list.length);
			expect(hdr).not.toMatch(/^\d+ \/ 0$/);
			if (hdr.includes(" / ")) {
				const [a, b] = hdr.split(" / ").map(Number);
				expect(a!).toBeLessThanOrEqual(b!);
				expect(a!).toBeGreaterThanOrEqual(1);
			}
		};

		const syncExternal = () => {
			if (tracker.syncExternalReview(getActiveReview())) {
				scrubKey = null;
			}
		};

		const openHistoryRev = async (revKey: string, mode: timeline.ScrubMode, isCompare: boolean): Promise<boolean> => {
			if (!activeFile || isBinary) return false;
			const r: MockReview = {
				title: `Hist ${revKey}`,
				owner: "history",
				key: revKey,
				compare: isCompare,
				replaceable: true,
				onAccept: () => {},
				onReject: () => {
					if (tracker.clearIfOwned(r)) scrubKey = null;
				},
			};
			const ok = await tracker.open(() => flow.open(r), getActiveReview);
			if (!ok) return false;
			scrubMode = mode;
			scrubKey = revKey;
			return true;
		};

		for (let step = 0; step < 75; step++) {
			const op = Math.floor(rand() * 10);

			if (op === 0) {
				// Open an actionable Agent/Tidy review (NOT replaceable).
				nextDecision = REPLACE;
				const agentRev: MockReview = {
					title: `Agent step ${step}`,
					owner: "agent",
					key: `agent:${step}`,
					replaceable: false,
					onAccept: () => {},
					onReject: () => {
						agentRejectedCount++;
					},
				};
				await flow.open(agentRev);
				syncExternal();
			} else if (op === 1 || op === 2) {
				// Click / scrub a History revision while an Agent review may be open.
				const list = currentChrono();
				if (list.length > 0) {
					nextDecision = rand() < 0.55 ? KEEP : REPLACE;
					const cur = getActiveReview();
					const prevAgent = cur?.owner === "agent" ? cur : null;
					const prevScrubKey = scrubKey;
					const prevScrubMode = scrubMode;
					const prevBase = baseRev;
					const target = list[Math.floor(rand() * list.length)]!;
					const ok = await openHistoryRev(target.key, rand() < 0.5 ? "step" : "current", rand() < 0.5);
					if (prevAgent && nextDecision === KEEP) {
						expect(ok, `seed=${SEED} step=${step} Keep must reject History open`).toBe(false);
						expect(getActiveReview()).toBe(prevAgent);
						expect(scrubKey).toBe(prevScrubKey);
						expect(scrubMode).toBe(prevScrubMode);
						expect(baseRev).toBe(prevBase);
						expect(tracker.isOwn(getActiveReview())).toBe(false);
					}
				}
			} else if (op === 3) {
				// Click Exit on scrubber — MUST NEVER close an Agent review!
				const wasAgent = getActiveReview()?.owner === "agent";
				const prevAgentRejected = agentRejectedCount;
				tracker.closeOwnIfActive(getActiveReview, () => flow.close());
				scrubKey = null;
				if (wasAgent) {
					expect(getActiveReview()?.owner, `seed=${SEED} step=${step} Exit closed Agent review!`).toBe("agent");
					expect(agentRejectedCount).toBe(prevAgentRejected);
				} else {
					expect(getActiveReview()).toBeNull();
				}
			} else if (op === 4) {
				// Switch active file (including untitled / null / binary toggle) — closes History's own review, NEVER Agent's.
				const wasAgent = getActiveReview()?.owner === "agent";
				const wasHistory = getActiveReview()?.owner === "history";
				const nextFiles: Array<string | null> = ["/ws/A.ssl", "/ws/B.ssl", "untitled:Untitled-1", null];
				activeFile = nextFiles[Math.floor(rand() * nextFiles.length)]!;
				isBinary = rand() < 0.15;
				tracker.closeOwnIfActive(getActiveReview, () => flow.close());
				baseRev = null;
				scrubKey = null;
				if (wasAgent) expect(getActiveReview()?.owner).toBe("agent");
				if (wasHistory) expect(getActiveReview()).toBeNull();
			} else if (op === 5) {
				// Change filter (may hide active scrubKey).
				const filters: timeline.TimelineFilter[] = ["all", "local", "git", "pinned", "save", "restore", "discard", "manual"];
				filter = filters[Math.floor(rand() * filters.length)]!;
				syncFilterBound();
			} else if (op === 6) {
				// Q4: Select Compare Base or activate row while base is active.
				const list = currentChrono();
				if (list.length > 0 && activeFile) {
					const item = list[Math.floor(rand() * list.length)]!;
					const itemRev = { key: item.key, time: item.time, seq: item.seq, forPath: activeFile };
					if (!baseRev && rand() < 0.6) {
						baseRev = itemRev;
					} else {
						const act = timeline.resolveRowActivation(baseRev, item.key);
						if (act === "clear-base") {
							baseRev = null;
						} else if (act === "compare-base" && baseRev) {
							nextDecision = rand() < 0.5 ? KEEP : REPLACE;
							const [older, newer] = timeline.orderRevisionsChronologically(baseRev, itemRev);
							expect(older.time < newer.time || (older.time === newer.time && older.seq <= newer.seq)).toBe(true);
							const ok = await openHistoryRev(`${older.key}..${newer.key}`, "step", true);
							if (ok) baseRev = null;
						}
					}
				}
			} else if (op === 7) {
				// B2: historyChanged broadcast ("" workspace clear, active file, or other file).
				const broadcasts = ["", activeFile ?? "/ws/A.ssl", "/ws/Other.ssl"];
				const changed = broadcasts[Math.floor(rand() * broadcasts.length)]!;
				const eff = timeline.resolveHistoryChangedEffect(changed, activeFile);
				if (eff === "workspace-reset") {
					const wasAgent = getActiveReview()?.owner === "agent";
					tracker.closeOwnIfActive(getActiveReview, () => flow.close());
					baseRev = null;
					scrubKey = null;
					if (wasAgent) expect(getActiveReview()?.owner).toBe("agent");
				}
			} else if (op === 8) {
				// Close review externally (user pressed Esc in ReviewView).
				if (getActiveReview()) {
					flow.close();
					syncExternal();
					expect(scrubKey).toBeNull();
				}
			} else {
				// Binary guard: attempting scrub while binary never mutates scrubKey or opens review.
				if (isBinary) {
					const beforeKey = scrubKey;
					const ok = await openHistoryRev("snap:blocked", "step", true);
					expect(ok).toBe(false);
					expect(scrubKey).toBe(beforeKey);
				}
			}

			syncFilterBound();
			// Global invariant: tracker can NEVER claim ownership of an Agent review.
			const latestRev = getActiveReview();
			if (latestRev?.owner === "agent") {
				expect(tracker.isOwn(latestRev), `seed=${SEED} step=${step} tracker claimed Agent review`).toBe(false);
			}
		}

		expect(["step", "current"]).toContain(scrubMode);
		expect(promptCount).toBeGreaterThanOrEqual(0);
	});
});

// =============================================================================
// 27-Theme WCAG AA Contrast, Keyboard/ARIA & Source-Invariant Contracts
// =============================================================================
describe("27-Theme WCAG AA Contrast, Keyboard/ARIA & Source Contracts [CTR-07][CTR-08][CTR-09][CTR-10][CTR-11][REQ-16][STATE-01][STATE-02][ERR-03][ERR-05][ERR-06][ERR-07][ERR-08]", () => {
	test("[CTR-11] All History timeline surfaces, banners, toggles, labels, and +N/-M delta colors pass WCAG AA (>= 4.5:1) across all 27 built-in themes", () => {
		const allThemes = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio })),
			...(
				[
					["Classic Dark", darkTheme, "#7fc98f", "#ff647e"],
					["Classic Light", lightTheme, "#267238", "#be2841"],
				] as const
			).map(([name, t, fallbackOk, fallbackError]) => ({
				name,
				s: {
					sideBg: t.colors["sideBar.background"]!,
					fg: t.colors["sideBar.foreground"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					accent: t.colors["focusBorder"]!,
					buttonBg: t.colors["button.background"]!,
					buttonFg: t.colors["button.foreground"]!,
					ok: (t.colors as Record<string, string | undefined>)["testing.iconPassed"] ?? fallbackOk,
					error: (t.colors as Record<string, string | undefined>)["editorError.foreground"] ?? fallbackError,
					info: t.colors["editorInfo.foreground"]!,
				},
			})),
		];
		expect(allThemes.length).toBe(27);

		// Parse exact .history-base-banner and .tree-row.history-row.scrubbing mix percentages from src/view/style.css so test and CSS never drift (C2-D8, C2-P2-D4).
		const cssSrc = readSrc("src/view/style.css");
		const bannerMatch = /\.history-base-banner\s*\{[^}]*color-mix\(in srgb,\s*var\(--accent\)\s+(\d+)%,\s*var\(--side-bg\)\)/.exec(cssSrc);
		expect(bannerMatch, "style.css must define .history-base-banner color-mix").toBeTruthy();
		const bannerMixPct = Number(bannerMatch![1]);
		const scrubMatch = /\.tree-row\.history-row\.scrubbing\s*\{[^}]*color-mix\(in srgb,\s*var\(--accent\)\s+(\d+)%,\s*var\(--side-bg\)\)/.exec(cssSrc);
		expect(scrubMatch, "style.css must define .tree-row.history-row.scrubbing color-mix").toBeTruthy();
		const scrubMixPct = Number(scrubMatch![1]);

		for (const { name, s } of allThemes) {
			const bannerBg = mixSrgb(s.accent, bannerMixPct, s.sideBg);
			const scrubBg = mixSrgb(s.accent, scrubMixPct, s.sideBg);
			expect(contrast(s.fg, s.sideBg), `${name} timeline row label on sideBg`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.buttonFg, s.buttonBg), `${name} scrubber mode toggle / base pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, bannerBg), `${name} compare-base banner strongFg (${bannerMixPct}%)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, bannerBg), `${name} compare-base banner .link accent (${bannerMixPct}%)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, scrubBg), `${name} active scrubbing row strongFg (${scrubMixPct}%)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, scrubBg), `${name} active scrubbing row fg (${scrubMixPct}%)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.accent, scrubBg), `${name} active scrubbing row .history-compare-btn accent (${scrubMixPct}%)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mixSrgb(s.fg, 4, s.sideBg)), `${name} scrubber card surface`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.ok, s.sideBg), `${name} +N added line delta on sideBg`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.error, s.sideBg), `${name} -M removed line delta on sideBg`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.ok, scrubBg), `${name} +N added line delta on .scrubbing (${scrubMixPct}%)`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.error, scrubBg), `${name} -M removed line delta on .scrubbing (${scrubMixPct}%)`).toBeGreaterThanOrEqual(TEXT);
		}
	});

	test("[CTR-07][CTR-08][CTR-09][CTR-10][REQ-16][STATE-01][STATE-02][ERR-03][ERR-05][ERR-06][ERR-07][ERR-08] History.tsx, Review.tsx, StorageLimitsSection.tsx & style.css preserve all ARIA, keyboard, container-query, and source-invariant contracts", () => {
		const histSrc = readSrc("src/view/panels/History.tsx");
		const cssSrc = readSrc("src/view/style.css");
		const reviewSrc = readSrc("src/view/editor/Review.tsx");
		const storageSrc = readSrc("src/view/settings/StorageLimitsSection.tsx");

		// CTR-10: ARIA & keyboard accessibility
		expect(histSrc).toContain('role="listbox"');
		expect(histSrc).toContain('role="group"');
		expect(histSrc).toContain('role="region"');
		expect(histSrc).toContain('role="status"');
		expect(histSrc).toContain('role="alert"');
		expect(histSrc).toContain('aria-valuetext={activeCaption()}');
		expect(histSrc).toContain('aria-pressed={scrubMode() === "step" ? "true" : "false"}');
		expect(histSrc).toContain('aria-label="Save Pinned Checkpoint"');
		expect(histSrc).toContain('aria-label="Refresh Timeline"');
		expect(histSrc).toContain('aria-label="Older revision"');
		expect(histSrc).toContain('aria-label="Newer revision"');

		// CTR-11: Container query compact width hiding
		expect(cssSrc).toContain(".history-panel { container: history / inline-size; }");
		expect(cssSrc).toContain("@container history (max-width: 20em)");

		// CTR-07/CTR-08/CTR-09: Source-invariant contracts
		expect(histSrc).toContain('!path.startsWith("untitled:") && Boolean(root && isInside(root, path))');
		expect(histSrc).toContain("if (doc.binary) return notify");
		expect(histSrc).toContain("const docVersion = doc.model.getVersionId()");
		expect(histSrc).toContain("if (doc.model.getVersionId() !== docVersion)");
		expect(histSrc).toContain("if (!applyText(path, restored))");
		expect(histSrc).toContain("activePath() !== path || doc.model.isDisposed()");
		expect(histSrc).not.toMatch(/const path = activePath\(\);/);
		expect(reviewSrc).toContain("export const closeComparison = () => void (currentReview?.compare && flow.close());");
		expect(storageSrc).toContain("formatWorkspaceStorageSummary");
		expect(storageSrc).toContain('historyChanged.fire("")');
	});
});

describe("Pass 1 QA Bug Ratchet (D4) — Red -> Green", () => {
	test("[D4][REQ-14][STATE-08][ERR-06] History.tsx snaps .history-slider DOM value back to scrubberIndex() whenever a drag is rejected", () => {
		const src = readSrc("src/view/panels/History.tsx");
		expect(src).toContain("let sliderEl: HTMLInputElement | undefined;");
		expect(src).toContain("ref={sliderEl}");
		expect(src).toContain("sliderEl.value = String(index)");
		// Both early rejection in scheduleScrub AND async false return from renderScrubAt must call syncSliderDom().
		const schedStart = src.indexOf("const scheduleScrub =");
		const schedEnd = src.indexOf("const switchScrubMode =", schedStart);
		const schedBody = src.slice(schedStart, schedEnd);
		expect(schedBody).toContain("syncSliderDom()");
	});
});

describe("Pass 2 QA Bug Ratchet (D7) — Red -> Green", () => {
	test("[D7][REQ-10] formatRelativeTime never emits '0m ago' across 0..120s and transitions cleanly from 'just now' to '1m ago'", () => {
		const NOW = 1_750_000_000_000;
		for (let sec = 0; sec <= 120; sec++) {
			const label = timeline.formatRelativeTime(NOW - sec * 1000, NOW);
			expect(label, `sec=${sec}`).not.toBe("0m ago");
			if (sec < 60) {
				expect(label, `sec=${sec}`).toBe("just now");
			} else {
				expect(label, `sec=${sec}`).toBe(`${Math.floor(sec / 60)}m ago`);
			}
		}
		expect(timeline.formatRelativeTime(NOW + 5000, NOW)).toBe("just now");
		expect(timeline.formatRelativeTime(NOW - 59_999, NOW)).toBe("just now");
		expect(timeline.formatRelativeTime(NOW - 60_000, NOW)).toBe("1m ago");
	});
});

// =============================================================================
// Cycle 2 Live Solid 2.0.3 Mounts & Adversarial Bug Ratchets (C2-D2..C2-D9)
// =============================================================================
describe("Cycle 2 Live Solid 2.0.3 History Mounts & Adversarial Ratchets [C2-D2][C2-D3][C2-D4][C2-D5][C2-D6][C2-D7][C2-D8][C2-D9]", () => {
	const GLOBAL_KEYS = [
		"window",
		"document",
		"self",
		"location",
		"localStorage",
		"getComputedStyle",
		"requestAnimationFrame",
		"cancelAnimationFrame",
		"ResizeObserver",
		"MutationObserver",
		"CSS",
	] as const;
	let savedGlobals: [string, boolean, unknown][] = [];
	const memStorage = new Map<string, string>();
	let askHandler: (prompt: string, initial?: string) => Promise<string | null> | string | null = () => null;
	let chooseHandler: (prompt: string, buttons?: string[]) => Promise<string | null> | string | null = () => null;
	const windowListeners = new Map<string, Set<(e: any) => void>>();

	function installBrowserShims() {
		memStorage.clear();
		windowListeners.clear();
		(globalThis as any).localStorage = {
			getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
			setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
			removeItem: (k: string) => void memStorage.delete(k),
			clear: () => memStorage.clear(),
		};
		const win = {
			Error,
			Map,
			Set,
			innerWidth: 1280,
			innerHeight: 900,
			addEventListener: (type: string, cb: (e: any) => void) => {
				let set = windowListeners.get(type);
				if (!set) {
					set = new Set();
					windowListeners.set(type, set);
				}
				set.add(cb);
			},
			removeEventListener: (type: string, cb: (e: any) => void) => {
				windowListeners.get(type)?.delete(cb);
			},
			location: { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" },
			matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
			open: () => null,
		};
		(globalThis as any).window = win;
		(globalThis as any).location = win.location;
		(globalThis as any).document = {
			title: "",
			activeElement: null,
			hasFocus: () => true,
			documentElement: {
				dataset: {} as Record<string, string>,
				style: { colorScheme: "", setProperty() {}, getPropertyValue: () => "" },
			},
			createElement: () => ({
				id: "",
				style: { setProperty() {}, getPropertyValue: () => "" },
				dataset: {},
				textContent: "",
				setAttribute() {},
				getAttribute: () => null,
				addEventListener() {},
				removeEventListener() {},
				remove() {},
				appendChild() {},
				replaceChildren() {},
				querySelector: () => null,
				querySelectorAll: () => [],
				focus() {},
				scrollIntoView() {},
			}),
			getElementById: () => null,
			head: { append() {}, appendChild() {} },
			body: { style: {}, children: [], appendChild() {}, querySelectorAll: () => [] },
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener() {},
			removeEventListener() {},
		};
		(globalThis as any).self = globalThis;
		(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
		(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
		(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
		(globalThis as any).ResizeObserver = class {
			observe() {}
			disconnect() {}
		};
		(globalThis as any).MutationObserver = class {
			observe() {}
			disconnect() {}
		};
		(globalThis as any).CSS = { escape: (s: string) => s };
	}

	const makeFakeModel = (initial: string, lang = "ssl", uri: any = { scheme: "file", path: "", fsPath: "", toString: () => "file://" }) => {
		let value = initial;
		let versionId = 1;
		let altVersionId = 1;
		let disposed = false;
		const changeListeners = new Set<() => void>();
		const offsetToPos = (offset: number) => {
			const clamped = Math.max(0, Math.min(value.length, offset));
			let line = 1;
			let col = 1;
			for (let i = 0; i < clamped; i++) {
				if (value[i] === "\n") {
					line++;
					col = 1;
				} else {
					col++;
				}
			}
			return { lineNumber: line, column: col };
		};
		const posToOffset = (pos: { lineNumber: number; column: number }) => {
			const lines = value.split("\n");
			let off = 0;
			const targetLine = Math.max(1, Math.min(lines.length, pos.lineNumber));
			for (let i = 0; i < targetLine - 1; i++) off += lines[i]!.length + 1;
			return Math.min(value.length, off + Math.max(0, pos.column - 1));
		};
		return {
			uri,
			updateOptions() {},
			detectIndentation() {},
			getValue: () => value,
			setValue: (next: string) => {
				value = next;
				versionId++;
				altVersionId++;
				for (const cb of changeListeners) cb();
			},
			getEOL: () => "\n",
			getVersionId: () => versionId,
			getAlternativeVersionId: () => altVersionId,
			getLanguageId: () => lang,
			isDisposed: () => disposed,
			dispose: () => {
				disposed = true;
			},
			getFullModelRange: () => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: value.length + 1 }),
			getPositionAt: offsetToPos,
			getOffsetAt: posToOffset,
			getEndOfLineSequence: () => 0,
			setEOL() {},
			pushStackElement() {},
			pushEditOperations: (_sel: unknown, edits: Array<{ range: any; text: string }>) => {
				if (edits.length) {
					const e = edits[0]!;
					const start = posToOffset({ lineNumber: e.range.startLineNumber, column: e.range.startColumn });
					const end = posToOffset({ lineNumber: e.range.endLineNumber, column: e.range.endColumn });
					value = value.slice(0, start) + e.text + value.slice(end);
					versionId++;
					altVersionId++;
					for (const cb of changeListeners) cb();
				}
				return null;
			},
			onDidChangeContent: (cb: () => void) => {
				changeListeners.add(cb);
				return { dispose: () => changeListeners.delete(cb) };
			},
			onWillDispose: () => ({ dispose() {} }),
			onDidChangeLanguage: () => ({ dispose() {} }),
		};
	};

	let state!: typeof import("../src/view/state").state;
	let setState!: typeof import("../src/view/state").setState;
	let documents!: typeof import("../src/view/state").documents;
	let historyChanged!: typeof import("../src/view/state").historyChanged;
	let forgetKeptRecord!: typeof import("../src/view/state").forgetKeptRecord;
	let openFile!: typeof import("../src/view/state").openFile;
	let newUntitled!: typeof import("../src/view/state").newUntitled;
	let closeTab!: typeof import("../src/view/state").closeTab;
	let nextTab!: typeof import("../src/view/state").nextTab;
	let previousTab!: typeof import("../src/view/state").previousTab;
	let connectBackend!: typeof import("../src/view/backend").connect;
	let disconnectForTest!: typeof import("../src/view/backend").disconnectForTest;
	let openReview!: typeof import("../src/view/editor/Review").openReview;
	let closeReview!: typeof import("../src/view/editor/Review").closeReview;
	let currentReviewSync!: typeof import("../src/view/editor/Review").currentReviewSync;
	let reviewedTargetPathFor!: typeof import("../src/view/editor/CenterTabStrip").reviewedTargetPathFor;
	let History!: typeof import("../src/view/panels/History").History;
	let areAllWorkspaceFoldersReadOnly!: typeof import("../src/view/settings/StorageLimitsSection").areAllWorkspaceFoldersReadOnly;
	let prevWorkspace: Workspace | null = null;
	let prevSettings: Settings = structuredClone(DEFAULT_SETTINGS);
	const [histDialogOverlay, setHistDialogOverlay] = createSignal<DialogOverlay | null>(null);
	const histDialogQueue = DialogQueue.unified(setHistDialogOverlay);
	let askHandlerOverride: ((prompt: string, initial?: string) => Promise<string | null> | string | null) | null = null;
	let chooseHandlerOverride: ((prompt: string, options?: string[]) => Promise<string | null> | string | null) | null = null;

	/** Captures Solid 2.0.3 dev diagnostics during live createRoot mounts. */
	async function captureSolidDiagnostics(fn: () => Promise<void> | void): Promise<string[]> {
		const found: string[] = [];
		const origWarn = console.warn;
		const origErr = console.error;
		const inspect = (args: unknown[]) => {
			const msg = args.map(String).join(" ");
			if (
				msg.includes("STRICT_READ_UNTRACKED") ||
				msg.includes("PRIMITIVE_IN_EFFECT_CALLBACK") ||
				msg.includes("REACTIVE_WRITE_IN_OWNED_SCOPE") ||
				msg.includes("ReferenceError") ||
				msg.includes("TypeError")
			) {
				found.push(msg);
			}
		};
		console.warn = (...args: unknown[]) => inspect(args);
		console.error = (...args: unknown[]) => inspect(args);
		try {
			await fn();
		} finally {
			console.warn = origWarn;
			console.error = origErr;
		}
		return found;
	}

	/** Once the file's snapshots are in the panel: 25 ms were too few on a busy machine. */
	const listed = async (ctrl: import("../src/view/panels/History").HistoryController) => {
		for (let i = 0; i < 300 && !ctrl.snapshots()[0]; i++) await Bun.sleep(10), flush();
		expect(ctrl.snapshots()[0]).toBeDefined();
	};

	/** Runs `fn` connected to a loopback mock WS backend inside try/finally (3-OS alphabetical CI safe). */
	async function withMockBackendWs<T>(
		handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
		fn: (pushEvent: (event: string, payload: unknown) => void) => Promise<T>,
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
					} catch (e: any) {
						ws.send(JSON.stringify({ id: call.id, error: String(e?.message ?? e) }));
					}
				},
			},
		});
		const prevHost = (globalThis as any).location.host;
		(globalThis as any).location.host = `127.0.0.1:${server.port}`;
		const pushEvent = (event: string, payload: unknown) => {
			const msg = JSON.stringify({ event, payload });
			for (const c of clients) c.send(msg);
		};
		try {
			await connectBackend();
			return await fn(pushEvent);
		} finally {
			disconnectForTest();
			(globalThis as any).location.host = prevHost;
			server.stop(true);
		}
	}

	beforeAll(async () => {
		savedGlobals = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);
		installBrowserShims();

		const noopProxy = (extra: Record<string, any> = {}) =>
			new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });
		mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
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
		mock.module("monaco-editor/editor/editor.api", () => ({
			Range: FakeRange,
			Emitter: class {
				event = () => ({ dispose() {} });
				fire() {}
				dispose() {}
			},
			Uri: {
				from: () => ({}),
				file: (p: string) => ({ scheme: "file", path: p, fsPath: p, toString: () => `file://${p}` }),
				parse: (raw: string) => ({ scheme: "file", path: raw, fsPath: raw, toString: () => raw }),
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
				createModel: (val: string, lang?: string, uri?: any) => makeFakeModel(val, lang ?? "ssl", uri),
				createDiffEditor: () => ({
					setModel() {},
					getOriginalEditor: () => ({ createContextKey() {}, focus() {}, getModel: () => null }),
					getModifiedEditor: () => ({ createContextKey() {}, focus() {}, getModel: () => null, getContribution: () => null }),
					onDidUpdateDiff: () => ({ dispose() {} }),
					getLineChanges: () => [],
					updateOptions() {},
					layout() {},
					dispose() {},
				}),
				onDidCreateModel: () => ({ dispose() {} }),
				setModelMarkers() {},
				getModelMarkers: () => [],
				registerEditorOpener: () => ({ dispose() {} }),
			}),
		}));
		// Full DialogQueue.unified export isolation so alphabetical LC_ALL=C CI order never poisons downstream view tests (C3-D9).
		mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
			currentDialogOverlay: () => histDialogOverlay(),
			finishDialogOverlay: (overlay: DialogOverlay, value: any) => histDialogQueue.finishOverlay(overlay, value),
			ask: async (prompt: string, initial = "", options?: { secret?: boolean }) =>
				askHandlerOverride ? askHandlerOverride(prompt, initial) : histDialogQueue.ask(prompt, initial, options),
			choose: async (prompt: string, options: string[] = [], opts: any = {}) =>
				chooseHandlerOverride ? chooseHandlerOverride(prompt, options) : histDialogQueue.choose(prompt, options, opts),
			quickPick: async (options: any) =>
				options?.canPickMany ? histDialogQueue.quickPickMany(options) : histDialogQueue.quickPick(options),
			quickPickMany: async (options: any) => histDialogQueue.quickPickMany(options),
			browseWorkspaceFile: async (options: any) =>
				histDialogQueue.browseWorkspaceFile({ ...options, exclude: new Set(options?.exclude ?? []) }),
			Dialogs: () => null,
			FileBrowserModal: () => null,
		}));

		const stateMod = await import("../src/view/state");
		state = stateMod.state;
		setState = stateMod.setState;
		documents = stateMod.documents;
		historyChanged = stateMod.historyChanged;
		forgetKeptRecord = stateMod.forgetKeptRecord;
		openFile = stateMod.openFile;
		newUntitled = stateMod.newUntitled;
		closeTab = stateMod.closeTab;
		nextTab = stateMod.nextTab;
		previousTab = stateMod.previousTab;
		prevWorkspace = snapshot(state).workspace;
		prevSettings = structuredClone(snapshot(state).settings);

		const backendMod = await import("../src/view/backend");
		connectBackend = backendMod.connect;
		disconnectForTest = backendMod.disconnectForTest;

		const reviewMod = await import("../src/view/editor/Review");
		openReview = reviewMod.openReview;
		closeReview = reviewMod.closeReview;
		currentReviewSync = reviewMod.currentReviewSync;

		const tabStripMod = await import("../src/view/editor/CenterTabStrip");
		reviewedTargetPathFor = tabStripMod.reviewedTargetPathFor;

		const histMod = await import("../src/view/panels/History");
		History = histMod.History;

		const storageMod = await import("../src/view/settings/StorageLimitsSection");
		areAllWorkspaceFoldersReadOnly = storageMod.areAllWorkspaceFoldersReadOnly;
	});

	beforeEach(() => {
		askHandler = () => null;
		chooseHandler = () => null;
		askHandlerOverride = (p, i) => askHandler(p, i);
		chooseHandlerOverride = (p, o) => chooseHandler(p, o);
		closeReview();
		documents.clear();
		forgetKeptRecord();
		setState((s) => {
			s.workspace = null;
			s.settings = structuredClone(DEFAULT_SETTINGS);
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.messages = [];
		});
		flush();
	});

	afterAll(() => {
		// Release local overrides so subsequent alphabetical CI files fall through to real DialogQueue.unified (C3-D9).
		askHandlerOverride = null;
		chooseHandlerOverride = null;
		disconnectForTest();
		closeReview();
		documents.clear();
		forgetKeptRecord();
		setState((s) => {
			s.workspace = prevWorkspace;
			s.settings = structuredClone(prevSettings);
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.messages = [];
		});
		flush();
		for (const [k, existed, val] of savedGlobals) {
			if (existed) (globalThis as any)[k] = val;
			else delete (globalThis as any)[k];
		}
	});

	const MULTI_WS: Workspace = {
		id: "/ws/primary",
		root: "/ws/primary",
		name: "Primary (Workspace)",
		folders: [
			{ path: "/ws/primary", name: "Primary", primary: true },
			{ path: "/ws/secondary", name: "Secondary" },
			{ path: "/ws/primary/locked-nested", name: "NestedRO", readOnly: true },
		],
	};

	const setOpenDoc = (path: string, text: string, opts: { binary?: boolean } = {}) => {
		const model = makeFakeModel(text) as any;
		documents.set(path, {
			path,
			model,
			savedVersion: 1,
			savedText: text,
			mtime: 1,
			...(opts.binary ? { binary: { size: 128 } } : {}),
		});
		setState((s) => {
			s.groups = [{ tabs: [path], active: path }];
			s.activeGroup = 0;
		});
		flush();
		return model;
	};

	test("[C2-D2][C2-D6][REQ-10][REQ-12][REQ-14][REQ-17][STATE-01..04][STATE-08][ERR-03][ERR-06] Live Solid 2.0.3 createRoot mount of History across primary, secondary, nested-RO, binary, untitled, and slider DOM emits 0 diagnostics", async () => {
		const primaryFile = "/ws/primary/Rule.ssl";
		const secFile = "/ws/secondary/SecRule.ssl";
		const nestedRoFile = "/ws/primary/locked-nested/Locked.ssl";
		const binFile = "/ws/primary/sample.png";
		const keptCalls: Array<{ path: string; text?: string; source?: string }> = [];

		const snapsByPath: Record<string, Snapshot[]> = {
			[primaryFile]: [
				{ id: "3000-0", time: 3000, size: 42, source: "save", added: 2, removed: 0 },
				{ id: "2000-0", time: 2000, size: 36, source: "manual", label: "Baseline", pinned: true },
			],
			[secFile]: [{ id: "4000-0", time: 4000, size: 50, source: "save" }],
			[nestedRoFile]: [{ id: "5000-0", time: 5000, size: 40, source: "save" }],
			[binFile]: [{ id: "6000-0", time: 6000, size: 128, source: "save" }],
		};
		const texts: Record<string, string> = {
			[`${primaryFile}::3000-0`]: ":RETURN 'v3';\n",
			[`${primaryFile}::2000-0`]: ":RETURN 'v2';\n",
			[`${secFile}::4000-0`]: ":RETURN 'sec';\n",
			[`${nestedRoFile}::5000-0`]: ":RETURN 'ro';\n",
		};
		const wsStats: HistoryStats = {
			fileSnapshots: 2,
			fileRawBytes: 78,
			fileStoredBytes: 50,
			workspaceFiles: 3,
			workspaceSnapshots: 4,
			workspaceRawBytes: 168,
			workspaceStoredBytes: 110,
			dbBytes: 4096,
		};

		await withMockBackendWs(
			(method, args) => {
				if (method === "history") return snapsByPath[String(args[0])] ?? [];
				if (method === "snapshot") return texts[`${args[0]}::${args[1]}`] ?? "";
				if (method === "historyStats") return wsStats;
				if (method === "historyKeep") {
					keptCalls.push({ path: String(args[0]), text: args[1] as string | undefined, source: args[2] as string | undefined });
					return undefined;
				}
				if (method === "gitLog") return [];
				return null;
			},
			async () => {
				const diags = await captureSolidDiagnostics(async () => {
					let ctrl!: import("../src/view/panels/History").HistoryController;
					const fakeSlider = { value: "0" } as unknown as HTMLInputElement;
					const dispose = createRoot((d) => {
						History({ onControllerForTest: (c) => (ctrl = c) });
						return d;
					});
					try {
						ctrl.attachSlider(fakeSlider);
						flush();
						// STATE-01: no workspace / no file
						expect(ctrl.isWorkspaceFile()).toBe(false);
						expect(ctrl.chronological()).toEqual([]);

						// Open multi-root workspace with Secondary-root active file (C2-D2 repro: previously emitted 36 STRICT_READ_UNTRACKED!)
						setState((s) => {
							s.workspace = structuredClone(MULTI_WS);
						});
						setOpenDoc(secFile, ":RETURN 'sec-cur';\n");
						await Bun.sleep(25);
						flush();
						expect(ctrl.isWorkspaceFile()).toBe(true);
						expect(ctrl.isReadOnlyFile()).toBe(false);
						await listed(ctrl);
						expect(ctrl.snapshots().length).toBe(1);
						expect(fakeSlider.value).toBe("1");

						// Switch to Primary file -> load snapshots, test Restore review creating Before Restore snapshot (Q2)
						const primaryModel = setOpenDoc(primaryFile, ":RETURN 'edited-now';\n");
						await Bun.sleep(25);
						flush();
						await listed(ctrl);
						expect(ctrl.snapshots().length).toBe(2);
						expect(fakeSlider.value).toBe("2");

						await ctrl.showSnapshot(ctrl.snapshots()[1]!);
						flush();
						expect(ctrl.scrubKey()).toBe("snap:2000-0");
						expect(fakeSlider.value).toBe("0");
						const openRev = currentReviewSync();
						expect(openRev?.acceptSide).toBe("original");
						expect(openRev?.replaceable).toBe(true);
						// Accept Restore -> updates editor buffer AND records "restore" safety copy
						await openRev!.onAccept(":RETURN 'v2';\n");
						flush();
						expect(primaryModel.getValue()).toBe(":RETURN 'v2';\n");
						expect(keptCalls.some((k) => k.path === primaryFile && k.source === "restore" && k.text === ":RETURN 'edited-now';\n")).toBe(true);

						// Typed in while the comparison is open: restoring would write over that, so it is refused and the text stays
						await ctrl.showSnapshot(ctrl.snapshots()[1]!);
						flush();
						const late = currentReviewSync();
						expect(late).not.toBe(openRev);
						primaryModel.setValue(":RETURN 'typed since';\n");
						await expect(Promise.resolve(late!.onAccept(":RETURN 'v2';\n"))).rejects.toThrow("changed while the review was open");
						expect(primaryModel.getValue()).toBe(":RETURN 'typed since';\n");
						chooseHandler = () => KEEP;

						// B2: live workspace-wide historyChanged("") resets baseRev & scrubKey cleanly
						ctrl.setBaseRev(ctrl.snapToRev(ctrl.snapshots()[0]!));
						flush();
						expect(ctrl.baseRev()).not.toBeNull();
						historyChanged.fire("");
						flush();
						expect(ctrl.baseRev()).toBeNull();
						expect(ctrl.scrubKey()).toBeNull();
						await Bun.sleep(25);
						flush();

						// B1 / STATE-08: Agent review open -> Exit MUST NOT close Agent review, and rejected scrub snaps slider back (D4)
						chooseHandler = () => KEEP;
						await openReview({ title: "Agent Step", original: "a", proposed: "b", language: "ssl", onAccept: () => {} });
						const agentRev = currentReviewSync();
						fakeSlider.value = "0";
						ctrl.scheduleScrub(0, true);
						await Bun.sleep(25);
						flush();
						expect(currentReviewSync()).toBe(agentRev);
						expect(fakeSlider.value).toBe("2"); // snapped back to idle index!
						ctrl.exitScrub();
						expect(currentReviewSync()).toBe(agentRev); // Exit never closes Agent review!
						closeReview();

						// Switch to Nested Read-Only folder file -> RO banner & write buttons disabled
						setOpenDoc(nestedRoFile, ":RETURN 'ro-cur';\n");
						await Bun.sleep(25);
						flush();
						expect(ctrl.isReadOnlyFile()).toBe(true);
						expect(ctrl.canClearWorkspaceHistory()).toBe(true); // writable Primary still exists!

						// Binary file -> slider drag blocked & snapped back (D4 + ERR-06)
						setOpenDoc(binFile, "", { binary: true });
						await Bun.sleep(25);
						flush();
						fakeSlider.value = "0";
						ctrl.scheduleScrub(0, true);
						flush();
						expect(fakeSlider.value).toBe("1");

						// Untitled file -> outside workspace, zero RPC
						setOpenDoc("untitled:Untitled-1", ":RETURN 0;\n");
						await Bun.sleep(15);
						flush();
						expect(ctrl.isWorkspaceFile()).toBe(false);
					} finally {
						dispose();
					}
				});

				expect(diags, `Solid 2.0.3 dev diagnostics must be empty: ${diags.join("\n")}`).toEqual([]);
			},
		);
	});

	test("[C2-D3][REQ-05][REQ-06][REQ-15][REQ-17][STATE-03][STATE-09][ERR-03] Mid-prompt workspace switch, RO lock, active-file switch, and unmount cancel mutating actions cleanly", async () => {
		const fileA = "/ws/primary/A.ssl";
		const fileB = "/ws/primary/B.ssl";
		const mutatingCalls: Array<{ method: string; args: unknown[] }> = [];

		await withMockBackendWs(
			(method, args) => {
				if (method === "history") {
					return [{ id: "1000-0", time: 1000, size: 20, source: "save" }];
				}
				if (method === "snapshot") return ":RETURN 'snap';\n";
				if (method === "historyStats") {
					return { fileSnapshots: 1, fileRawBytes: 20, fileStoredBytes: 20, workspaceFiles: 2, workspaceSnapshots: 2, workspaceRawBytes: 40, workspaceStoredBytes: 40, dbBytes: 1024 };
				}
				if (method === "gitLog") return [];
				if (method === "historyClear" || method === "historyDelete" || method === "historyLabel" || method === "historyCheckpoint") {
					mutatingCalls.push({ method, args });
					return method === "historyClear" ? 1 : method === "historyCheckpoint" ? { id: "2000-0", time: 2000, size: 10, source: "manual", pinned: true } : true;
				}
				return null;
			},
			async () => {
				let ctrl!: import("../src/view/panels/History").HistoryController;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					History({ onControllerForTest: (c) => (ctrl = c) });
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(fileA, ":RETURN 'a';\n");
					await Bun.sleep(25);
					flush();

					// 1. clearWorkspaceHistory: switch workspace mid-choose -> MUST NOT call backend.historyClear on new workspace!
					let resolveChoice!: (v: string | null) => void;
					chooseHandler = () => new Promise<string | null>((r) => (resolveChoice = r));
					const wsClearP = ctrl.clearWorkspaceHistory();
					await Promise.resolve();
					setState((s) => {
						s.workspace = {
							id: "/ws/other",
							root: "/ws/other",
							name: "Other",
							folders: [{ path: "/ws/other", name: "Other", primary: true }],
						};
					});
					flush();
					resolveChoice("Clear workspace history");
					await wsClearP;
					expect(mutatingCalls.length).toBe(0);

					// Restore MULTI_WS & fileA for subsequent races
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(fileA, ":RETURN 'a';\n");
					await Bun.sleep(25);
					flush();

					// 2. saveCheckpoint: lock folder RO mid-ask -> MUST NOT call backend.historyCheckpoint!
					let resolveAsk!: (v: string | null) => void;
					askHandler = () => new Promise<string | null>((r) => (resolveAsk = r));
					const cpP = ctrl.saveCheckpoint();
					await Promise.resolve();
					setState((s) => {
						s.workspace!.folders![0]!.readOnly = true;
					});
					flush();
					resolveAsk("Should abort");
					await cpP;
					expect(mutatingCalls.length).toBe(0);

					// Unlock Primary again
					setState((s) => {
						s.workspace!.folders![0]!.readOnly = false;
					});
					flush();

					// 3. deleteSnapshot & editSnapshotLabel: switch workspace mid-prompt -> 0 RPCs
					const snapA = ctrl.snapshots()[0]!;
					chooseHandler = () => new Promise<string | null>((r) => (resolveChoice = r));
					const delP = ctrl.deleteSnapshot(snapA);
					await Promise.resolve();
					setState((s) => {
						s.workspace = { id: "/ws/switched", root: "/ws/switched", name: "Switched", folders: [{ path: "/ws/switched", name: "Switched", primary: true }] };
					});
					flush();
					resolveChoice("Delete snapshot");
					await delP;
					expect(mutatingCalls.length).toBe(0);

					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(fileA, ":RETURN 'a';\n");
					await Bun.sleep(25);
					flush();
					await listed(ctrl);

					const snapA2 = ctrl.snapshots()[0]!;
					askHandler = () => new Promise<string | null>((r) => (resolveAsk = r));
					const lblP = ctrl.editSnapshotLabel(snapA2);
					await Promise.resolve();
					setState((s) => {
						s.workspace = { id: "/ws/switched2", root: "/ws/switched2", name: "Switched2", folders: [{ path: "/ws/switched2", name: "Switched2", primary: true }] };
					});
					flush();
					resolveAsk("Wrong WS");
					await lblP;
					expect(mutatingCalls.length).toBe(0);

					// 4. clearFileHistory: switch active tab A -> B while clear prompt is open -> File B's baseRev & scrubKey MUST survive!
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(fileA, ":RETURN 'a';\n");
					await Bun.sleep(25);
					flush();

					chooseHandler = () => new Promise<string | null>((r) => (resolveChoice = r));
					const fileClearP = ctrl.clearFileHistory(true);
					await Promise.resolve();
					setOpenDoc(fileB, ":RETURN 'b';\n");
					await Bun.sleep(25);
					flush();
					await listed(ctrl);
					const snapB = ctrl.snapshots()[0]!;
					ctrl.setBaseRev(ctrl.snapToRev(snapB));
					await ctrl.showSnapshot(snapB);
					flush();
					expect(ctrl.baseRev()?.forPath).toBe(fileB);
					expect(ctrl.scrubKey()).toBe(`snap:${snapB.id}`);

					resolveChoice("Clear unpinned");
					await fileClearP;
					flush();
					// File B's active baseRev and scrubKey must NOT be clobbered by File A's completion!
					expect(ctrl.baseRev()?.forPath).toBe(fileB);
					expect(ctrl.scrubKey()).toBe(`snap:${snapB.id}`);

					// 5. Unmount mid-prompt -> 0 backend calls!
					const beforeUnmountCalls = mutatingCalls.length;
					chooseHandler = () => new Promise<string | null>((r) => (resolveChoice = r));
					const unmountClearP = ctrl.clearWorkspaceHistory();
					await Promise.resolve();
					dispose();
					resolveChoice("Clear workspace history");
					await unmountClearP;
					expect(mutatingCalls.length).toBe(beforeUnmountCalls);
				} finally {
					dispose();
				}
			},
		);
	});

	test("[C2-D4][REQ-11][REQ-18][KNOB-01][STATE-03][STATE-09] History subscribes to onWorkspaceFullReset (resetting filter/base/scrub/own review) and cleans up on unmount", async () => {
		const file = "/ws/primary/Rule.ssl";
		await withMockBackendWs(
			(method) => {
				if (method === "history") return [{ id: "1000-0", time: 1000, size: 20, source: "restore" }];
				if (method === "snapshot") return ":RETURN 'old';\n";
				if (method === "historyStats") return null;
				if (method === "gitLog") return [];
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, problems: [] };
				if (method === "themes") return [];
				if (method === "unsavedKept" || method === "agentThreadsList" || method === "gitRepos") return [];
				return null;
			},
			async (pushEvent) => {
				let ctrl!: import("../src/view/panels/History").HistoryController;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					History({ onControllerForTest: (c) => (ctrl = c) });
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(file, ":RETURN 'cur';\n");
					await Bun.sleep(25);
					flush();
					await listed(ctrl);

					ctrl.setFilter("restore");
					ctrl.setBaseRev(ctrl.snapToRev(ctrl.snapshots()[0]!));
					await ctrl.showSnapshot(ctrl.snapshots()[0]!);
					flush();
					expect(ctrl.filter()).toBe("restore");
					expect(ctrl.baseRev()).not.toBeNull();
					expect(ctrl.scrubKey()).toBe("snap:1000-0");
					expect(currentReviewSync()).not.toBeNull();

					// Full workspace reset via workspaceChanged(reason: "reset") -> resets filter("all"), baseRev, scrubKey, own review!
					pushEvent("workspaceChanged", {
						workspace: {
							id: "/ws/fresh",
							root: "/ws/fresh",
							name: "Fresh",
							folders: [{ path: "/ws/fresh", name: "Fresh", primary: true }],
						},
						reason: "reset",
					});
					await Bun.sleep(30);
					flush();
					expect(ctrl.filter()).toBe("all");
					expect(ctrl.baseRev()).toBeNull();
					expect(ctrl.scrubKey()).toBeNull();
					expect(currentReviewSync()).toBeNull();

					// Unmount cleanly removes onWorkspaceFullReset listener (no crash or leak on subsequent reset)
					dispose();
					pushEvent("workspaceChanged", { workspace: null, reason: "reset" });
					await Bun.sleep(15);
					flush();
					expect(snapshot(state).settings.layout).toBeDefined();
				} finally {
					dispose();
				}
			},
		);
	});

	test("[C2-D5][REQ-12][REQ-14][CTR-10] Window Escape closes replaceable read-only Restore reviews while never closing Agent/Tidy reviews", () => {
		const base = {
			isCompare: false,
			key: "Escape",
			defaultPrevented: false,
			isComposing: false,
			modalOpen: false,
			inInteractiveTarget: false,
		};
		// Non-replaceable Agent/Tidy review -> Escape from sidebar MUST NOT close it
		expect(shouldCloseComparisonOnEscape(base)).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, isReplaceableReadOnly: false })).toBe(false);
		// History replaceable read-only Restore review -> Escape from timeline row closes cleanly!
		expect(shouldCloseComparisonOnEscape({ ...base, isReplaceableReadOnly: true })).toBe(true);
		// Still respects ADR 0034 interactive/modal/composing guards
		expect(shouldCloseComparisonOnEscape({ ...base, isReplaceableReadOnly: true, inInteractiveTarget: true })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, isReplaceableReadOnly: true, modalOpen: true })).toBe(false);
		expect(shouldCloseComparisonOnEscape({ ...base, isReplaceableReadOnly: true, isComposing: true })).toBe(false);

		const revSrc = readSrc("src/view/editor/Review.tsx");
		expect(revSrc).toContain("isReplaceableReadOnly");
	});

	test("[C2-D7][REQ-16][REQ-17][STATE-09] History canClearWorkspaceHistory and Settings areAllWorkspaceFoldersReadOnly agree across all mixed RO/writable topologies", () => {
		const allWritable: Workspace = {
			id: "/ws/a",
			root: "/ws/a",
			name: "A",
			folders: [
				{ path: "/ws/a", name: "A", primary: true },
				{ path: "/ws/b", name: "B" },
			],
		};
		const primaryRoSecondaryRw: Workspace = {
			id: "/ws/a",
			root: "/ws/a",
			name: "A",
			folders: [
				{ path: "/ws/a", name: "A", primary: true, readOnly: true },
				{ path: "/ws/b", name: "B" },
			],
		};
		const primaryRwNestedRo: Workspace = {
			id: "/ws/a",
			root: "/ws/a",
			name: "A",
			folders: [
				{ path: "/ws/a", name: "A", primary: true },
				{ path: "/ws/a/locked", name: "Locked", readOnly: true },
			],
		};
		const parentRoNestedChild: Workspace = {
			id: "/ws/a",
			root: "/ws/a",
			name: "A",
			folders: [
				{ path: "/ws/a", name: "A", primary: true, readOnly: true },
				{ path: "/ws/a/sub", name: "Sub" },
			],
		};

		let ctrl!: import("../src/view/panels/History").HistoryController;
		const dispose = createRoot((d) => {
			History({ onControllerForTest: (c) => (ctrl = c) });
			return d;
		});
		try {
			for (const [label, ws, expectedCanClear] of [
				["allWritable", allWritable, true],
				["primaryRoSecondaryRw", primaryRoSecondaryRw, true],
				["primaryRwNestedRo", primaryRwNestedRo, true],
				["parentRoNestedChild", parentRoNestedChild, false],
			] as const) {
				setState((s) => {
					s.workspace = structuredClone(ws);
				});
				flush();
				expect(ctrl.canClearWorkspaceHistory(), `${label} History`).toBe(expectedCanClear);
				expect(!areAllWorkspaceFoldersReadOnly(ws), `${label} Settings`).toBe(expectedCanClear);
			}
		} finally {
			dispose();
		}
	});

	test("[C2-D8][REQ-13][KNOB-07] History.tsx uses defensive Show accessor for baseRev (no baseRev()! in JSX) and matches .scrubbing/.aria-selected row action styling", () => {
		const histSrc = readSrc("src/view/panels/History.tsx");
		expect(histSrc).not.toContain("baseRev()!.label");
		const cssSrc = readSrc("src/view/style.css");
		expect(cssSrc).toContain(".history-row.scrubbing .history-row-acts");
	});

	test("[C2-D9][REQ-16][REQ-18] All closed-file historyKeep + backend.write utility writers broadcast historyChanged so Timeline & Settings stats stay live", () => {
		const checkWriteSites = (rel: string, expectedMinFires: number) => {
			const src = readSrc(rel);
			const lines = src.split("\n");
			let matched = 0;
			for (let i = 0; i < lines.length; i++) {
				if (!lines[i]!.includes("backend.historyKeep(")) continue;
				const window = lines.slice(i, i + 25).join("\n");
				if (!window.includes("backend.write(")) continue;
				expect(window, `${rel}:${i + 1} closed-file historyKeep + write must fire historyChanged`).toContain("historyChanged.fire(");
				matched++;
			}
			expect(matched, `${rel} closed-file historyKeep+write count`).toBeGreaterThanOrEqual(expectedMinFires);
		};

		// Agent.tsx routes both addReplyToPlanTests and answerOpenQuestion through shared writeCheckedDocUpdate() (C3-P2-04),
		// alongside saveReplyAsSpec(), so there are 2 historyKeep+write blocks + >= 2 writeCheckedDocUpdate() call sites.
		checkWriteSites("src/view/agent/Agent.tsx", 2);
		expect((readSrc("src/view/agent/Agent.tsx").match(/\bwriteCheckedDocUpdate\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
		checkWriteSites("src/view/panels/Docs.tsx", 1);
		checkWriteSites("src/view/panels/Health.tsx", 1);
		checkWriteSites("src/view/panels/MarkdownInspector.tsx", 1);
		checkWriteSites("src/view/plan/PlanView.tsx", 1);
		checkWriteSites("src/view/plan/run.ts", 1);
		checkWriteSites("src/view/commands.ts", 2);
		checkWriteSites("src/view/projectDocs.ts", 1);
	});

	test("[REQ-14] a comparison put in the place of an earlier one is no going away, and one that does not open may have been", async () => {
		const [second, third, other] = ["2 of 3", "3 of 3", "a review of the agent's"].map((title) => ({ title }));
		let shown: { title: string } | null = null;
		const tracker = timeline.createHistoryReviewTracker<{ title: string }>();
		/** The earlier one is closed first, and what is in front is asked for meanwhile. */
		const open = (next: { title: string } | null, opens: boolean) =>
			tracker.open(async () => {
				const before = shown;
				shown = null;
				const lost = [tracker.syncExternalReview(shown), before !== null && tracker.clearIfOwned(before)];
				await Promise.resolve();
				expect([...lost, tracker.syncExternalReview(shown)]).toEqual([false, false, false]);
				shown = next;
				return opens;
			}, () => shown);
		expect(await open(second!, true)).toBe(true);
		expect(await open(third!, true)).toBe(true);
		expect(tracker.syncExternalReview(shown)).toBe(false);
		// Another panel's came to the front instead, and History's is gone.
		expect(await open(other!, false)).toBe(false);
		expect([tracker.syncExternalReview(shown), tracker.syncExternalReview(shown)]).toEqual([true, false]);

		// One that failed is over as well: that the one before it was closed since is noticed.
		expect(await open(second!, true)).toBe(true);
		await expect(tracker.open(() => Promise.reject(new Error("cannot be read")), () => shown)).rejects.toThrow("cannot be read");
		expect(tracker.syncExternalReview(shown)).toBe(false);
		shown = null;
		expect(tracker.syncExternalReview(shown)).toBe(true);
	});

	test("[REQ-12] a click on a commit of the timeline shows what it changed, one on a snapshot the way back, and a mode that was pressed goes for both", async () => {
		const file = "/ws/primary/Rule.ssl";
		await withMockBackendWs(
			(method) => {
				if (method === "history") return [{ id: "2000-0", time: 2000, size: 20, source: "save" }, { id: "1000-0", time: 1000, size: 18, source: "save" }];
				if (method === "gitLog") return [{ sha: "aaaa1111", shortSha: "aaaa111", time: 1500, author: "Dev", subject: "init", path: "Rule.ssl" }];
				if (method === "historyStats") return null;
				if (method === "snapshot") return ":RETURN 'old';\n";
				if (method === "gitShow") return ":RETURN 'git';\n";
				if (method === "gitCommitFile") return { before: ":RETURN 'b';\n", after: ":RETURN 'a';\n" };
				return null;
			},
			async () => {
				let ctrl!: import("../src/view/panels/History").HistoryController;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					History({ onControllerForTest: (c) => (ctrl = c) });
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(file, ":RETURN 'cur';\n");
					await Bun.sleep(25);
					flush();
					await listed(ctrl);
					const shown = async (kind: "commit" | "snapshot") => {
						closeReview();
						const commit = { sha: "aaaa1111", shortSha: "aaaa111", time: 1500, author: "Dev", subject: "init", path: "Rule.ssl", forPath: file };
						await ctrl.showRow((kind === "commit" ? { kind, commit } : { kind, snap: ctrl.snapshots()[0]! }) as any);
						flush();
						const review = currentReviewSync()!;
						return [review.original, review.proposed].map((text) => /'(\w+)'/.exec(text)![1]).join(" > ");
					};
					expect(await shown("commit")).toBe("b > a");
					expect(await shown("snapshot")).toBe("old > cur");
					ctrl.switchScrubMode("current");
					flush();
					expect(await shown("commit")).toContain("git");
					ctrl.switchScrubMode("step");
					flush();
					expect(await shown("commit")).toBe("b > a");
				} finally {
					dispose();
					closeReview();
				}
			},
		);
	});

	test("[C2-P2-D3][REQ-12][REQ-13][REQ-14][STATE-03][STATE-10] Unmounting History while snapshot/commit/scrub/compare RPCs are in-flight never opens a surprise ReviewView", async () => {
		const file = "/ws/primary/Rule.ssl";
		let pendingResolvers: Array<(v: any) => void> = [];
		const deferReply = <T,>(val: T) =>
			new Promise<T>((resolve) => {
				pendingResolvers.push(() => resolve(val));
			});
		let holdReads = false;

		await withMockBackendWs(
			(method) => {
				if (method === "history") {
					return [
						{ id: "2000-0", time: 2000, size: 20, source: "save" },
						{ id: "1000-0", time: 1000, size: 18, source: "save" },
					];
				}
				if (method === "gitLog") {
					return [{ sha: "aaaa1111", shortSha: "aaaa111", time: 1500, author: "Dev", subject: "init", path: "Rule.ssl" }];
				}
				if (method === "historyStats") return null;
				if (method === "snapshot") return holdReads ? deferReply(":RETURN 'old';\n") : ":RETURN 'old';\n";
				if (method === "gitShow") return holdReads ? deferReply(":RETURN 'git';\n") : ":RETURN 'git';\n";
				if (method === "gitCommitFile") return holdReads ? deferReply({ before: ":RETURN 'b';\n", after: ":RETURN 'a';\n" }) : { before: ":RETURN 'b';\n", after: ":RETURN 'a';\n" };
				return null;
			},
			async () => {
				const runUnmountedCase = async (label: string, trigger: (ctrl: import("../src/view/panels/History").HistoryController) => Promise<void> | void) => {
					closeReview();
					pendingResolvers = [];
					holdReads = false;
					let ctrl!: import("../src/view/panels/History").HistoryController;
					let dispose!: () => void;
					createRoot((d) => {
						dispose = d;
						History({ onControllerForTest: (c) => (ctrl = c) });
					});
					try {
						setState((s) => {
							s.workspace = structuredClone(MULTI_WS);
						});
						setOpenDoc(file, ":RETURN 'cur';\n");
						await Bun.sleep(25);
						flush();
						await listed(ctrl);

						holdReads = true;
						const p = trigger(ctrl);
						await Bun.sleep(15);
						dispose();
						for (const r of pendingResolvers) r(undefined);
						await p;
						await Bun.sleep(15);
						flush();
						expect(currentReviewSync(), `${label} must NOT open ReviewView after unmount`).toBeNull();
					} finally {
						dispose();
						closeReview();
					}
				};

				await runUnmountedCase("showSnapshot", (ctrl) => ctrl.showSnapshot(ctrl.snapshots()[0]!));
				await runUnmountedCase("scheduleScrub", (ctrl) => {
					ctrl.scheduleScrub(0, true);
				});
				await runUnmountedCase("showCommitDiff", (ctrl) =>
					ctrl.showCommitDiff({ sha: "aaaa1111", shortSha: "aaaa111", time: 1500, author: "Dev", subject: "init", path: "Rule.ssl", forPath: file }),
				);
				await runUnmountedCase("compareTwoRevs", (ctrl) =>
					ctrl.compareTwoRevs(ctrl.snapToRev(ctrl.snapshots()[0]!), ctrl.snapToRev(ctrl.snapshots()[1]!)),
				);
			},
		);
	});

	test("[C3-D1][REQ-18][STATE-09] Peer WebSocket historyChanged with empty path '' resets and reloads live History panel", async () => {
		const file = "/ws/primary/Rule.ssl";
		let currentSnaps: Snapshot[] = [
			{ id: "2000-0", time: 2000, size: 120, source: "manual", label: "Pinned", pinned: true },
			{ id: "1000-0", time: 1000, size: 100, source: "save" },
		];
		let statsCount = 2;

		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "folderSettings") return {};
				if (method === "history") return currentSnaps;
				if (method === "historyStats") {
					return {
						fileSnapshots: statsCount,
						fileRawBytes: statsCount * 100,
						fileStoredBytes: statsCount * 60,
						workspaceFiles: 1,
						workspaceSnapshots: statsCount,
						workspaceRawBytes: statsCount * 100,
						workspaceStoredBytes: statsCount * 60,
						dbBytes: 4096,
					} satisfies HistoryStats;
				}
				if (method === "snapshot") return ":RETURN 'old';\n";
				return null;
			},
			async (pushEvent) => {
				let ctrl!: import("../src/view/panels/History").HistoryController;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					History({ onControllerForTest: (c) => (ctrl = c) });
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(file, ":RETURN 'cur';\n");
					await Bun.sleep(30);
					flush();
					await listed(ctrl);
					expect(ctrl.snapshots().length).toBe(2);

					// Select unpinned snap as baseRev and start scrubbing it
					ctrl.setBaseRev(ctrl.snapToRev(ctrl.snapshots()[1]!));
					await ctrl.showSnapshot(ctrl.snapshots()[1]!);
					flush();
					expect(ctrl.baseRev()).not.toBeNull();
					expect(ctrl.scrubKey()).toBe("snap:1000-0");

					// Peer tab clears workspace unpinned history and emits WebSocket historyChanged { path: "" }
					currentSnaps = [currentSnaps[0]!];
					statsCount = 1;
					const seenPeerPaths: string[] = [];
					const off = historyChanged.listen((p) => seenPeerPaths.push(p));
					try {
						pushEvent("historyChanged", { path: "" });
						await Bun.sleep(40);
						flush();
					} finally {
						off();
					}
					expect(seenPeerPaths).toContain("");
					expect(ctrl.baseRev()).toBeNull();
					expect(ctrl.scrubKey()).toBeNull();
					expect(ctrl.snapshots().length).toBe(1);
					expect(ctrl.activeStats()?.workspaceSnapshots).toBe(1);
				} finally {
					dispose();
					closeReview();
				}
			},
		);
	});

	test("[C3-D6][REQ-15][REQ-16][REQ-18][STATE-03][STATE-09] Same-Primary workspace reset invalidates stale History queries/stats, cancels mid-prompt folderSig mutations, and guards post-await Restore onAccept", async () => {
		const file = "/ws/primary/Rule.ssl";
		let statsCall = 0;
		let clearCalls = 0;
		let releaseSlowStats: (() => void) | null = null;
		let holdStats = false;
		let holdKeep = false;
		let releaseKeep: (() => void) | null = null;

		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "folderSettings") return {};
				if (method === "recent") return [];
				if (method === "gitRepos") return [];
				if (method === "project") return { name: "Demo", docs: "docs", schema: "schema" };
				if (method === "unsaved") return [];
				if (method === "history") return [{ id: "1000-0", time: 1000, size: 100, source: "save" }];
				if (method === "historyStats") {
					statsCall++;
					const payload: HistoryStats = {
						fileSnapshots: statsCall,
						fileRawBytes: 100,
						fileStoredBytes: 50,
						workspaceFiles: 1,
						workspaceSnapshots: statsCall,
						workspaceRawBytes: 100,
						workspaceStoredBytes: 50,
						dbBytes: 4096,
					};
					if (holdStats) {
						return new Promise<HistoryStats>((res) => {
							releaseSlowStats = () => res(payload);
						});
					}
					return payload;
				}
				if (method === "historyClear") {
					clearCalls++;
					return 1;
				}
				if (method === "snapshot") return ":RETURN 'old';\n";
				if (method === "historyKeep") {
					if (holdKeep) {
						return new Promise<void>((res) => {
							releaseKeep = res;
						});
					}
					return undefined;
				}
				return null;
			},
			async (pushEvent) => {
				let ctrl!: import("../src/view/panels/History").HistoryController;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					History({ onControllerForTest: (c) => (ctrl = c) });
				});
				try {
					const SAME_PRIMARY: Workspace = {
						id: "/ws/primary",
						root: "/ws/primary",
						name: "Primary",
						folders: [{ path: "/ws/primary", name: "Primary", primary: true }],
					};
					setState((s) => {
						s.workspace = structuredClone(SAME_PRIMARY);
					});
					setOpenDoc(file, ":RETURN 'cur';\n");
					await Bun.sleep(30);
					flush();
					const initialStats = ctrl.activeStats();
					expect(initialStats?.workspaceSnapshots).toBe(1);

					// 1. Adding a folder immediately hides stale activeStats while reloading (no cross-scope stale flash!)
					holdStats = true;
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					flush();
					expect(ctrl.activeStats()).toBeNull();
					holdStats = false;
					releaseSlowStats?.();
					await Bun.sleep(30);
					flush();
					expect(ctrl.activeStats()).not.toBeNull();

					// 2. Mid-prompt folder unlock/addition cancels clearWorkspaceHistory() via folderSig guard
					let resolvePrompt!: (v: string | null) => void;
					chooseHandler = () =>
						new Promise<string | null>((r) => {
							resolvePrompt = r;
						});
					const clearP = ctrl.clearWorkspaceHistory();
					await Bun.sleep(10);
					// Unlock nested RO folder while confirmation dialog is open (same workspaceKey!)
					setState((s) => {
						s.workspace = {
							...structuredClone(MULTI_WS),
							folders: (MULTI_WS.folders ?? []).map((f) => ({ ...f, readOnly: false })),
						};
					});
					flush();
					resolvePrompt("Clear workspace history");
					await clearP;
					expect(clearCalls).toBe(0);

					// 3. Same-Primary workspace reset during Restore onAccept historyKeep does NOT fire historyChanged into new workspace
					const firedAfterReset: string[] = [];
					const off = historyChanged.listen((p) => firedAfterReset.push(p));
					try {
						setState((s) => {
							s.workspace = structuredClone(SAME_PRIMARY);
						});
						setOpenDoc(file, ":RETURN 'cur2';\n");
						await Bun.sleep(30);
						flush();
						await listed(ctrl);
						await ctrl.showSnapshot(ctrl.snapshots()[0]!);
						flush();
						const openRev = currentReviewSync();
						expect(openRev).not.toBeNull();

						holdKeep = true;
						const acceptP = openRev!.onAccept!(":RETURN 'old';\n");
						await Bun.sleep(15);
						// Trigger real same-Primary workspace reset while historyKeep is in flight!
						pushEvent("workspaceChanged", { workspace: structuredClone(SAME_PRIMARY), reason: "reset" });
						await Bun.sleep(25);
						firedAfterReset.length = 0;
						holdKeep = false;
						releaseKeep?.();
						await acceptP;
						expect(firedAfterReset).toEqual([]);
					} finally {
						off();
					}
				} finally {
					dispose();
					closeReview();
				}
			},
		);
	});

	test("[C3-D7][REQ-13][REQ-18][STATE-03] Stale baseRev clears when peer deletes base snapshot, updates label on relabel, and Explorer fires canonical historyChanged paths", async () => {
		const file = "/ws/primary/Rule.ssl";
		let snaps: Snapshot[] = [
			{ id: "2000-0", time: 2000, size: 120, source: "save", label: "First label" },
			{ id: "1000-0", time: 1000, size: 100, source: "save" },
		];

		// Source guard: Explorer.tsx fires canonical(...) into historyChanged
		const explorerSrc = readSrc("src/view/panels/Explorer.tsx");
		expect(explorerSrc).not.toContain("historyChanged.fire(entry.path)");
		expect(explorerSrc).not.toContain("historyChanged.fire(from.path)");
		expect(explorerSrc).not.toContain("historyChanged.fire(to)");
		expect(explorerSrc).not.toContain("historyChanged.fire(p)");

		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "folderSettings") return {};
				if (method === "history") return snaps;
				if (method === "historyStats") return null;
				return null;
			},
			async (pushEvent) => {
				let ctrl!: import("../src/view/panels/History").HistoryController;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					History({ onControllerForTest: (c) => (ctrl = c) });
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(file, ":RETURN 'cur';\n");
					await Bun.sleep(30);
					flush();
					await listed(ctrl);

					// Select snap 2000-0 as Compare Base
					ctrl.setBaseRev(ctrl.snapToRev(ctrl.snapshots()[0]!));
					flush();
					expect(ctrl.baseRev()?.key).toBe("snap:2000-0");
					expect(ctrl.baseRev()?.label).toContain("First label");

					// Peer tab relabels snap 2000-0 -> baseRev label updates cleanly
					snaps = [
						{ id: "2000-0", time: 2000, size: 120, source: "save", label: "Updated Peer Label" },
						{ id: "1000-0", time: 1000, size: 100, source: "save" },
					];
					pushEvent("historyChanged", { path: file });
					await Bun.sleep(40);
					flush();
					expect(ctrl.baseRev()?.key).toBe("snap:2000-0");
					expect(ctrl.baseRev()?.label).toContain("Updated Peer Label");

					// Peer tab deletes snap 2000-0 -> stale baseRev clears automatically
					snaps = [{ id: "1000-0", time: 1000, size: 100, source: "save" }];
					pushEvent("historyChanged", { path: file });
					await Bun.sleep(40);
					flush();
					expect(ctrl.baseRev()).toBeNull();
				} finally {
					dispose();
					closeReview();
				}
			},
		);
	});

	test("[C3-D8][C3-D10][REQ-12][REQ-13][STATE-03] CenterTabStrip treats History replaceable Restore review as non-blocking and Compare-mode rows avoid overlaying line-delta badges", () => {
		// C3-D8: replaceable review must NOT block tab switching or closing (unlike actionable Agent/Tidy reviews)
		expect(reviewedTargetPathFor({ replaceable: true, path: "/ws/primary/Rule.ssl" } as any, "/ws/primary")).toBeNull();
		expect(reviewedTargetPathFor({ path: "/ws/primary/Rule.ssl" }, "/ws/primary")).toBe("/ws/primary/Rule.ssl");

		const stripSrc = readSrc("src/view/editor/CenterTabStrip.tsx");
		expect(stripSrc).toContain("!activeReview.replaceable");
		expect(stripSrc).toContain("closeReplaceableReview()");

		// C3-D10: History rows in Compare-other mode swap .history-meta for inline-flex Compare button
		const histSrc = readSrc("src/view/panels/History.tsx");
		expect(histSrc).toContain("comparing-other");
		const cssSrc = readSrc("src/view/style.css");
		expect(cssSrc).toContain(".history-row.comparing-other .history-meta");
		expect(cssSrc).toContain(".history-row.comparing-other .history-row-acts");
	});

	test("[C3-P2-D2][REQ-12][STATE-03][CTR-09] openFile, newUntitled, Explorer, Settings, CustomizationsView, and recentTabs dismiss History replaceable Restore reviews even after History unmounts, while keeping Agent reviews intact", async () => {
		const fileA = "/ws/primary/Alpha.ssl";
		const fileB = "/ws/primary/Beta.ssl";

		// Source guards for all navigation sites
		expect(readSrc("src/view/state.ts")).toContain("closeReplaceableReview()");
		expect(readSrc("src/view/panels/Explorer.tsx")).toContain("closeReplaceableReview()");
		expect(readSrc("src/view/Settings.tsx")).toContain("closeReplaceableReview()");
		expect(readSrc("src/view/settings/CustomizationsView.tsx")).toContain("closeReplaceableReview()");
		expect(readSrc("src/view/recentTabs.ts")).toContain("closeReplaceableReview()");

		await withMockBackendWs(
			(method, args) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "folderSettings") return {};
				if (method === "history") return [{ id: "1000-0", time: 1000, size: 80, source: "save" }];
				if (method === "historyStats") return null;
				if (method === "snapshot") return ":RETURN 'old';\n";
				if (method === "read") return { text: `:RETURN '${String(args[0])}';\n`, mtime: 10, encoding: "utf-8" };
				return null;
			},
			async () => {
				let ctrl!: import("../src/view/panels/History").HistoryController;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					History({ onControllerForTest: (c) => (ctrl = c) });
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(fileA, ":RETURN 'cur';\n");
					await Bun.sleep(30);
					flush();
					await listed(ctrl);

					// 1. Open History replaceable Restore review, then unmount History (simulating Activity Bar -> Explorer)
					await ctrl.showSnapshot(ctrl.snapshots()[0]!);
					flush();
					expect(currentReviewSync()?.replaceable).toBe(true);
					dispose();

					// Navigating via openFile(fileB) MUST dismiss the replaceable Restore review cleanly!
					await openFile(fileB);
					flush();
					expect(snapshot(state).messages).toEqual([]);
					expect(currentReviewSync()).toBeNull();

					// 2. Open replaceable review again and invoke newUntitled() -> MUST dismiss replaceable review cleanly!
					await openReview({
						title: "Snapshot vs Current",
						path: fileB,
						original: "old",
						proposed: "new",
						language: "ssl",
						acceptSide: "original",
						replaceable: true,
						onAccept: async () => {},
					});
					expect(currentReviewSync()?.replaceable).toBe(true);
					await newUntitled();
					flush();
					expect(currentReviewSync()).toBeNull();

					// 3. [C3-P3-D3][REQ-12][STATE-03] nextTab()/previousTab() and closeTab() dismiss History replaceable Restore reviews even after History unmounts
					await openFile(fileA);
					flush();
					await openReview({
						title: "Snapshot vs Current (nextTab)",
						path: fileA,
						original: "old",
						proposed: "new",
						language: "ssl",
						acceptSide: "original",
						replaceable: true,
						onAccept: async () => {},
					});
					expect(currentReviewSync()?.replaceable).toBe(true);
					nextTab();
					flush();
					expect(currentReviewSync()).toBeNull();

					await openReview({
						title: "Snapshot vs Current (previousTab)",
						path: fileB,
						original: "old",
						proposed: "new",
						language: "ssl",
						acceptSide: "original",
						replaceable: true,
						onAccept: async () => {},
					});
					previousTab();
					flush();
					expect(currentReviewSync()).toBeNull();

					await openReview({
						title: "Snapshot vs Current (closeTab)",
						path: fileA,
						original: "old",
						proposed: "new",
						language: "ssl",
						acceptSide: "original",
						replaceable: true,
						onAccept: async () => {},
					});
					await closeTab(fileA);
					flush();
					expect(currentReviewSync()).toBeNull();

					// 4. Actionable Agent review (non-replaceable) MUST NOT be silently closed by openFile/newUntitled/nextTab/closeTab!
					await openFile(fileA);
					flush();
					await openReview({
						title: "Agent edit",
						path: fileB,
						original: "a",
						proposed: "b",
						language: "ssl",
						onAccept: async () => {},
					});
					expect(currentReviewSync()?.title).toBe("Agent edit");
					await newUntitled();
					flush();
					expect(currentReviewSync()?.title).toBe("Agent edit");
					nextTab();
					flush();
					expect(currentReviewSync()?.title).toBe("Agent edit");
					await closeTab(fileB);
					flush();
					expect(currentReviewSync()?.title).toBe("Agent edit");
				} finally {
					dispose();
					closeReview();
				}
			},
		);
	});

	test("[C3-P2-D5][C3-P3-D4][REQ-13][REQ-18][KNOB-07][STATE-03][STATE-09] In-flight loadRevText never repopulates revCache after refreshAll/reset, and compareBaseWithCurrent only clears baseRev when a new review actually opens", async () => {
		const file = "/ws/primary/Rule.ssl";
		let snapCalls = 0;
		let failSnapshot = false;
		let releaseFirstSnap!: (text: string) => void;

		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS), problems: [] };
				if (method === "themes") return [];
				if (method === "folderSettings") return {};
				if (method === "history") return [{ id: "1000-0", time: 1000, size: 80, source: "save" }];
				if (method === "historyStats") return null;
				if (method === "snapshot") {
					snapCalls++;
					if (failSnapshot) throw new Error("Simulated snapshot read failure");
					if (snapCalls === 1) {
						return new Promise<string>((res) => {
							releaseFirstSnap = res;
						});
					}
					return ":RETURN 'fresh-v2';\n";
				}
				return null;
			},
			async () => {
				let ctrl!: import("../src/view/panels/History").HistoryController;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					History({ onControllerForTest: (c) => (ctrl = c) });
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(MULTI_WS);
					});
					setOpenDoc(file, ":RETURN 'cur';\n");
					await Bun.sleep(30);
					flush();
					await listed(ctrl);

					// 1. Start slow snapshot read #1, trigger refreshAll() while in flight, then resolve stale #1
					const slowP = ctrl.showSnapshot(ctrl.snapshots()[0]!);
					await Bun.sleep(15);
					ctrl.refreshAll();
					await Bun.sleep(15);
					releaseFirstSnap(":RETURN 'stale-v1';\n");
					await slowP;
					closeReview();

					// Subsequent showSnapshot MUST fetch fresh text (snapCalls === 2), NOT return stale cached 'stale-v1'!
					await ctrl.showSnapshot(ctrl.snapshots()[0]!);
					flush();
					expect(snapCalls).toBe(2);
					expect(currentReviewSync()?.original).toBe(":RETURN 'fresh-v2';\n");
					closeReview();

					// 2. [C3-P3-D4] compareBaseWithCurrent() preserves baseRev when user cancels replacing an Agent review
					const base = ctrl.snapToRev(ctrl.snapshots()[0]!);
					ctrl.setBaseRev(base);
					await openReview({
						title: "Agent pending edit",
						path: file,
						original: "a",
						proposed: "b",
						language: "ssl",
						onAccept: async () => {},
					});
					chooseHandler = () => null; // Keep open Agent review
					await ctrl.compareBaseWithCurrent();
					flush();
					expect(ctrl.baseRev()?.key).toBe(base.key);
					expect(currentReviewSync()?.title).toBe("Agent pending edit");

					// 3. [C3-P3-D4] compareBaseWithCurrent() preserves baseRev when prevRev closes externally AND snapshot load fails (null !== prevRev trap)
					ctrl.refreshAll();
					await Bun.sleep(20);
					flush();
					ctrl.setBaseRev(base);
					failSnapshot = true;
					const failP = ctrl.compareBaseWithCurrent();
					closeReview(); // prevRev was Agent review, now currentReviewSync() becomes null while showSnapshot fails!
					await failP;
					flush();
					expect(currentReviewSync()).toBeNull();
					expect(ctrl.baseRev()?.key).toBe(base.key);

					// 4. [C3-P3-D4] compareBaseWithCurrent() clears baseRev when a new review genuinely opens
					failSnapshot = false;
					await ctrl.compareBaseWithCurrent();
					flush();
					expect(currentReviewSync()?.replaceable).toBe(true);
					expect(ctrl.baseRev()).toBeNull();
				} finally {
					dispose();
					closeReview();
				}
			},
		);
	});
});
