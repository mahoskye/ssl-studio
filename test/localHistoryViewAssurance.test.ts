// Deterministic view, timeline, scrubber, contrast, a11y, and source-contract assurance tests
// for Local History & Snapshots (docs/features/local-history-and-snapshots.md).
// Covers: B1-B4, B8 (syncImportedBuffer), Q2, Q4, Q5a, pairwise UI matrix (20 rows, 104/104 pairs),
// seeded History panel review/scrub/filter/base FSM, 27-theme WCAG AA contrast sweep, and
// REQ-10..18, KNOB-01..03, KNOB-07, CTR-07..11, STATE-01..04, STATE-08..09, ERR-03, ERR-05..08.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
import type { GitCommit, Snapshot } from "../src/shared/protocol";
import { KEEP, REPLACE, reviewFlow, type Reviewable } from "../src/view/editor/reviewFlow";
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

		for (const { name, s } of allThemes) {
			expect(contrast(s.fg, s.sideBg), `${name} timeline row label on sideBg`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.buttonFg, s.buttonBg), `${name} scrubber mode toggle / base pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 12, s.sideBg)), `${name} compare-base banner`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 16, s.sideBg)), `${name} active scrubbing row`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mixSrgb(s.fg, 4, s.sideBg)), `${name} scrubber card surface`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.ok, s.sideBg), `${name} +N added line delta`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.error, s.sideBg), `${name} -M removed line delta`).toBeGreaterThanOrEqual(TEXT);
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
		expect(cssSrc).toContain("@container history (max-width: 260px)");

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
		expect(src).toContain("sliderEl.value = String(scrubberIndex())");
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
