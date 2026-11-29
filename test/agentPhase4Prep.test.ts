import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isFenceClose, matchFenceOpen, scanFencedBlocks, stripFencedBlocks, unclosedFenceIn, wrapInCodeFence } from "../src/shared/markdownFences";
import { isAllowedContextPath } from "../src/shared/paths";
import type { DocFile } from "../src/shared/protocol";
import { cut, MAX_WORK_PROMPT_CHARS, ticketsForFile, workFor, workLabel, workText } from "../src/shared/workContext";
import { applySimpleUnifiedDiff, composeQuestion, createContextAccumulator, extractFencedBlocks, Turns } from "../src/view/agent/logic";
import { isAllowedContextPath as assistIsAllowed, parseQuestions, parseSpec } from "../src/view/plan/assist";

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8");

describe("Phase 4 — shared CommonMark fence primitives & canonical path guard", () => {
	test("markdownFences handles nested backticks/tildes, inline spans, stripFencedBlocks, unclosedFenceIn, and wrapInCodeFence", () => {
		expect(matchFenceOpen("```ssl")).toEqual({ ch: "`", len: 3, info: "ssl", lang: "ssl" });
		// CommonMark §4.5: inline code span with backticks in info string is NOT a fence opener.
		expect(matchFenceOpen("```foo.ssl```")).toBeNull();
		expect(isFenceClose("````  ", { ch: "`", len: 3 })).toBe(true);
		expect(isFenceClose("``", { ch: "`", len: 3 })).toBe(false);
		expect(isFenceClose("~~~", { ch: "`", len: 3 })).toBe(false);

		const nested = [
			"Before prose",
			"````markdown",
			"Example:",
			"```ssl",
			":RETURN 1;",
			"```",
			"````",
			"After prose",
		].join("\n");
		const blocks = scanFencedBlocks(nested);
		expect(blocks).toHaveLength(1);
		expect(blocks[0]!.lang).toBe("markdown");
		expect(blocks[0]!.code).toContain("```ssl\n:RETURN 1;\n```");

		expect(stripFencedBlocks(nested)).toBe("Before prose\nAfter prose");
		expect(unclosedFenceIn("~~~ssl\n:RETURN 1;")).toEqual({ ch: "~", len: 3 });
		expect(unclosedFenceIn("~~~ssl\n:RETURN 1;\n~~~")).toBeNull();

		const wrapped = wrapInCodeFence("has ``` inside", "markdown");
		expect(wrapped.startsWith("````markdown\n")).toBe(true);
		expect(wrapped.endsWith("\n````")).toBe(true);
	});

	test("isAllowedContextPath is canonical in src/shared/paths.ts and re-exported by assist.ts", () => {
		expect(assistIsAllowed).toBe(isAllowedContextPath);
		expect(isAllowedContextPath("src/DueDates/Rule.ssl")).toBe(true);
		expect(isAllowedContextPath(".env")).toBe(false);
		expect(isAllowedContextPath("sub/.git/config")).toBe(false);
		expect(isAllowedContextPath("../secret.ssl")).toBe(false);
		expect(isAllowedContextPath("/etc/passwd")).toBe(false);
		expect(isAllowedContextPath("C:\\secret.ssl")).toBe(false);
	});

	test("plan assist jsonOf parses JSON inside fenced blocks even when JSON strings contain triple backticks", () => {
		const block = [
			"````json",
			JSON.stringify([{ question: "Should we keep ```ssl example``` in docs?", node: "n2" }]),
			"````",
		].join("\n");
		const questions = parseQuestions(block);
		expect(questions).toHaveLength(1);
		expect(questions[0]!.question).toContain("```ssl example```");

		const specReply = [
			"<<<SPEC",
			"## Prior art",
			"Uses existing helper.",
			">>>SPEC",
			"<<<UNITS",
			"````json",
			JSON.stringify([{ name: "Run", script: "A/Run.ssl", nodes: ["n1"], lines: 12 }]),
			"````",
			">>>UNITS",
			"<<<MAP",
			JSON.stringify([{ node: "n1", becomes: "Run" }]),
			">>>MAP",
			"<<<QUESTIONS",
			"[]",
			">>>QUESTIONS",
		].join("\n");
		const parsed = parseSpec(specReply);
		expect(parsed.units).toHaveLength(1);
		expect(parsed.units[0]!.name).toBe("Run");
	});
});

describe("Phase 4 — workContext priority, plan labels & reverse ticket attribution", () => {
	test("workLabel includes attached plans and workText places open questions & decisions before bulky specs", async () => {
		const files: DocFile[] = [
			{ group: "tickets", name: "T-1.md", path: "/ws/docs/tickets/T-1.md", exists: true, ticket: "T-1", title: "Big ticket", status: "in progress" },
			{ group: "specs", name: "spec1.md", path: "/ws/docs/specs/spec1.md", exists: true, title: "Spec 1", status: "draft", tickets: ["T-1"] },
			{ group: "specs", name: "spec2.md", path: "/ws/docs/specs/spec2.md", exists: true, title: "Spec 2", status: "draft", tickets: ["T-1"] },
			{ group: "specs", name: "spec3.md", path: "/ws/docs/specs/spec3.md", exists: true, title: "Spec 3", status: "draft", tickets: ["T-1"] },
			{ group: "specs", name: "spec4.md", path: "/ws/docs/specs/spec4.md", exists: true, title: "Spec 4", status: "draft", tickets: ["T-1"] },
			{ group: "specs", name: "spec5.md", path: "/ws/docs/specs/spec5.md", exists: true, title: "Spec 5", status: "draft", tickets: ["T-1"] },
			{ group: "specs", name: "spec6.md", path: "/ws/docs/specs/spec6.md", exists: true, title: "Spec 6", status: "draft", tickets: ["T-1"] },
			{ group: "plans", name: "Flow.plan.json", path: "/ws/design/Flow.plan.json", exists: true, title: "Flow", tickets: ["T-1"] },
			{ group: "knowledge", kind: "questions", name: "q1.md", path: "/ws/docs/knowledge/questions/q1.md", exists: true, title: "Must retain open question?", status: "open", tickets: ["T-1"] },
			{ group: "knowledge", kind: "decisions", name: "d1.md", path: "/ws/docs/knowledge/decisions/d1.md", exists: true, title: "Must retain ADR decision", status: "accepted", tickets: ["T-1"] },
		];
		const work = workFor(files, "T-1")!;
		expect(workLabel(work)).toContain("1 plan");
		expect(workLabel(work, { plans: false })).not.toContain("1 plan");

		const bigSpec = `# Spec\n\n${"Lorem ipsum dolor sit amet. ".repeat(160)}`;
		const text = await workText(work, async (p) => {
			if (p.includes("/specs/")) return bigSpec;
			if (p.endsWith("d1.md")) return "# ADR\n\n## Decision\nAlways keep audit trail.\n";
			if (p.endsWith("T-1.md")) return "# T-1\n\nMain ticket goal.";
			return null;
		});
		expect(text.length).toBeLessThanOrEqual(MAX_WORK_PROMPT_CHARS + 32);
		expect(text).toContain("QUESTIONS NOBODY HAS ANSWERED YET");
		expect(text).toContain("Must retain open question?");
		expect(text).toContain("DECISIONS ALREADY MADE");
		expect(text).toContain("Always keep audit trail.");
		expect(text.indexOf("QUESTIONS NOBODY HAS ANSWERED YET")).toBeLessThan(text.indexOf("SPEC Spec 1"));
	});

	test("ticketsForFile resolves indexed specs without own frontmatter via reverse ticket specs: links and ticket folders", () => {
		const files: DocFile[] = [
			{
				group: "tickets",
				name: "T-9.md",
				path: "/ws/docs/tickets/T-9/T-9.md",
				exists: true,
				ticket: "T-9",
				title: "Sample workflow",
				status: "in progress",
				specs: ["docs/specs/LinkedOnlyFromTicket.md"],
				ticketFolder: "/ws/docs/tickets/T-9",
			},
			{
				group: "specs",
				name: "LinkedOnlyFromTicket.md",
				path: "/ws/docs/specs/LinkedOnlyFromTicket.md",
				exists: true,
				title: "Spec without own ticket frontmatter",
			},
			{
				group: "docs",
				name: "notes.md",
				path: "/ws/docs/tickets/T-9/notes.md",
				exists: true,
				title: "Bundle note without frontmatter",
			},
			{
				group: "registries",
				name: "items.csv",
				path: "/ws/docs/registries/items.csv",
				exists: true,
				tickets: ["T-9"],
			},
		];
		expect(ticketsForFile(files, "/ws/docs/specs/LinkedOnlyFromTicket.md", "/ws")).toEqual(["T-9"]);
		expect(ticketsForFile(files, "/ws/docs/tickets/T-9/notes.md", "/ws")).toEqual(["T-9"]);
		// Multi-row CSV registries still do not claim a single file-level ticket.
		expect(ticketsForFile(files, "/ws/docs/registries/items.csv", "/ws")).toEqual([]);
	});
});

describe("Phase 4 — agent logic, diff safety & context accumulator", () => {
	test("composeQuestion uses neutral fence for unknown extensions and expands fence around nested backticks", () => {
		const unknown = composeQuestion("Explain", { file: "notes.hl7", label: "lines 1-2", code: "MSH|^~\\&" });
		expect(unknown).toContain("```\nMSH|^~\\&\n```");
		expect(unknown).not.toContain("```ssl");

		const nested = composeQuestion("Check", { file: "docs/Spec.md", label: "lines 1-4", code: "```ssl\n:RETURN 1;\n```" });
		expect(nested).toContain("````markdown\n```ssl\n:RETURN 1;\n```\n````");
	});

	test("applySimpleUnifiedDiff validates both ---/+++ headers and propagates shifted hunk delta monotonically", () => {
		const orig = ["h1", "h2", "h3", "a", "b", "c", "d", "e", "f", "g"].join("\n") + "\n";
		const mismatchedOldHeader = [
			"--- a/src/OtherFile.ssl",
			"+++ b/src/Target.ssl",
			"@@ -1,2 +1,2 @@",
			" h1",
			"-h2",
			"+H2",
		].join("\n");
		expect(applySimpleUnifiedDiff(orig, mismatchedOldHeader, "/ws/src/Target.ssl")).toBeNull();

		// Both hunks shifted down by +3 lines relative to the diff header: hunk 2 should find its target via updated delta!
		const shiftedTwoHunks = [
			"--- a/src/Target.ssl",
			"+++ b/src/Target.ssl",
			"@@ -1,2 +1,3 @@",
			" a",
			"+a2",
			" b",
			"@@ -5,2 +6,2 @@",
			" e",
			"-f",
			"+F",
		].join("\n");
		const patched = applySimpleUnifiedDiff(orig, shiftedTwoHunks, "/ws/src/Target.ssl");
		expect(patched).toBe(["h1", "h2", "h3", "a", "a2", "b", "c", "d", "e", "F", "g"].join("\n") + "\n");
	});

	test("createContextAccumulator records dropped slices in finish().dropped and breakdown", () => {
		const acc = createContextAccumulator(new Map(), 60, cut);
		expect(acc.addSlice("a", "Persona", "X".repeat(45))).toBe(true);
		expect(acc.addSlice("b", "BigDiff", "Y".repeat(40))).toBe(false);
		const res = acc.finish();
		expect(res.dropped).toEqual(["BigDiff"]);
		expect(res.breakdown).toContainEqual({ label: "BigDiff", chars: 40, status: "dropped" });
		expect(extractFencedBlocks("```ssl\n:RETURN 1;\n```")).toHaveLength(1);
	});
});

describe("Phase 4 — panel, tidy & rich handoff wiring invariants", () => {
	test("Agent.tsx, tidy.ts, PlanAssistant.tsx, PlanView.tsx, and Palette.tsx wire Phase 4 prep invariants", () => {
		const agentSrc = readSrc("src/view/agent/Agent.tsx");
		expect(agentSrc).toContain("s.attachedSkills = [];\n\t\t\t\t\t\ts.activeCustomAgent = null;");
		expect(agentSrc).toContain("buildReplyLinkIndex(docs(), state.workspace?.root)");
		expect(agentSrc).toContain("Clear unpinned");
		expect(agentSrc).not.toContain('aria-live="polite" aria-label="Conversation with the agent"');

		const tidySrc = readSrc("src/view/agent/tidy.ts");
		expect(tidySrc).not.toContain("session.ensureModel(");
		expect(tidySrc).toContain("if (wasRunning) void interrupt();");

		const runSrc = readSrc("src/view/plan/run.ts");
		expect(runSrc).toContain("export function resetAssists()");
		expect(runSrc).toContain("export async function planAgentHandoffOptions(");

		const testScriptSrc = readSrc("src/view/plan/testScript.ts");
		expect(testScriptSrc).toContain('if (snapshot(agent).status.state !== "ready") await start();');
		expect(testScriptSrc).toContain("pickPrimarySslBlock(");

		const buildRunSrc = readSrc("src/view/plan/buildRun.ts");
		expect(buildRunSrc).toContain("pickPrimarySslBlock(");

		const planViewSrc = readSrc("src/view/plan/PlanView.tsx");
		expect(planViewSrc).toContain("planAgentHandoffOptions(");
		expect(planViewSrc).toContain("void runBuildStage(scope.id || scope.label);");

		const paletteSrc = readSrc("src/view/panels/Palette.tsx");
		expect(paletteSrc).toContain("planAgentHandoffOptions(");
		expect(paletteSrc).not.toContain("scheduledNotice=");
		expect(paletteSrc).toContain("stepDriftItems");
	});

	test("adversarial review regressions: CommonMark tab fences, diff EOF/overlap guards, and workspace/plan invariants", async () => {
		// CommonMark §4.5: tab indentation (>=4 cols) is an indented code block, not a fenced code block.
		expect(matchFenceOpen("\t```ssl")).toBeNull();
		expect(isFenceClose("\t```", { ch: "`", len: 3 })).toBe(false);
		expect(scanFencedBlocks("\t```ssl\n:RETURN 1;\n\t```")).toEqual([]);

		// applySimpleUnifiedDiff: deleting all lines yields "", replacing no-newline last line adds trailing newline,
		// and overlapping/out-of-order hunks are rejected.
		const deleteAll = ["--- a/src/Empty.ssl", "+++ /dev/null", "@@ -1,2 +0,0 @@", "-line1", "-line2"].join("\n");
		expect(applySimpleUnifiedDiff("line1\nline2\n", deleteAll, "/ws/src/Empty.ssl")).toBe("");

		const addTrailingNl = [
			"--- a/src/NoNl.ssl",
			"+++ b/src/NoNl.ssl",
			"@@ -1,2 +1,2 @@",
			" a",
			"-b",
			"\\ No newline at end of file",
			"+b",
		].join("\n");
		expect(applySimpleUnifiedDiff("a\nb", addTrailingNl, "/ws/src/NoNl.ssl")).toBe("a\nb\n");

		const overlapping = [
			"@@ -1,2 +1,2 @@",
			" a",
			"-b",
			"+B",
			"@@ -2,2 +2,2 @@",
			" b",
			"-c",
			"+C",
		].join("\n");
		expect(applySimpleUnifiedDiff("a\nb\nc\n", overlapping)).toBeNull();

		// Workspace switch flushes active Agent thread BEFORE backend.openFolder and resets build runs cleanly.
		const stateSrc = readSrc("src/view/state.ts");
		expect(stateSrc.indexOf("await flushCurrentThread();")).toBeGreaterThan(0);
		expect(stateSrc.indexOf("await flushCurrentThread();")).toBeLessThan(stateSrc.indexOf("backend.openFolder(path)"));
		expect(stateSrc).toContain("resetBuildRuns();");

		// PlanAssistant distinguishes drift, stuck-only, and non-current spec Hero states.
		const paSrc = readSrc("src/view/plan/PlanAssistant.tsx");
		expect(paSrc).toContain("hasStuckOnly");
		expect(paSrc).toContain("hasBuiltDriftOnly");
		expect(paSrc).toContain('"Draft build in Agent"');
		expect(paSrc).toContain('"Fix drift with Agent"');
		expect(paSrc).toContain('"Resolve stuck units"');

		// Reference panel supports keyboard Enter/Space on inline code links and settled Hero button keeps hover contrast.
		expect(readSrc("src/view/panels/Reference.tsx")).toContain("onKeyDown={followReplyKeyDown}");
		expect(readSrc("src/view/plan/planCanvas.css")).toContain(".pa-build-trigger.settled:disabled:hover");

		// Round 2: extractFencedBlocks preserves real trailing blank diff context line so applySimpleUnifiedDiff succeeds.
		const diffMd = ["```diff", "@@ -1,3 +1,3 @@", " line1", "-old", "+new", "", "```"].join("\n");
		const extractedBlocks = extractFencedBlocks(diffMd);
		expect(extractedBlocks).toHaveLength(1);
		expect(applySimpleUnifiedDiff("line1\nold\n\n", extractedBlocks[0]!.code)).toBe("line1\nnew\n\n");

		// Round 2 wiring invariants: Agent handoff workspace sync, disposed-model guard, PlanAssistant active running Hero state,
		// separated hydrateSeq/threadLoadSeq, checked deleteThread, and serialized syncAgentConfig.
		const agentSrc = readSrc("src/view/agent/Agent.tsx");
		expect(agentSrc).toContain("export function openAgentWithDraft(text: string, opts?: AgentDraftOptions) {\n\tensureAgentWorkspace();");
		expect(agentSrc).toContain("!doc.model.isDisposed()");
		expect(paSrc).toContain("const isRunning = () => Boolean(a().running);");
		expect(paSrc).toContain('"Building…"');
		const storeSrc = readSrc("src/view/agent/store.ts");
		expect(storeSrc).toContain("let threadLoadSeq = 0;");
		expect(storeSrc).toContain("ok = await backend.agentThreadDelete(threadId, rawRoot);");
		expect(storeSrc).toContain("const isOwnTurn = activeTurn === turnState;");
		expect(storeSrc).toContain("deletedThreadIds");
		const backendSrc = readSrc("src/bun/backend.ts");
		expect(backendSrc).toContain("let agentConfigChain: Promise<void> = Promise.resolve();");
		expect(backendSrc).toContain("infoSeq++;\n\t\t\t\t\tinfo = null;");

		// Round 3 invariants: resetAssists/resetBuildRuns run BEFORE closeReview, searchableText guards disposal,
		// and web.ts never drops activeAgentSessions unconditionally on session.execution.*.
		expect(stateSrc.indexOf("resetAssists();")).toBeLessThan(stateSrc.indexOf("closeReview();"));
		expect(stateSrc.indexOf("resetBuildRuns();")).toBeLessThan(stateSrc.indexOf("closeReview();"));
		expect(stateSrc).toContain("let infoRefreshSeq = 0;");
		const factsSrc = readSrc("src/view/lsp/facts.ts");
		expect(factsSrc.match(/if \(model\.isDisposed\(\)\) return "";/g)?.length).toBeGreaterThanOrEqual(3);
		expect(readSrc("src/bun/web.ts")).not.toContain("activeAgentSessions.delete(sessionID)");

		// Round 4 invariants: per-session activeSessions lock in Agent, switchFolder infoRefreshSeq guard,
		// scope-pinned SettingsJsonEditor save with lspPath/agentModel side effects, filtered turns.event &
		// automation-isolated interrupt() in store.ts, and post-save stale-workspace guards in run.ts and tidy.ts.
		const bunAgentSrc = readSrc("src/bun/agent.ts");
		expect(bunAgentSrc).toContain("private activeSessions = new Map<string, symbol>();");
		expect(bunAgentSrc).toContain("this.activeSessions.set(sessionID, turnLock);");
		expect(stateSrc).toContain("const myInfoSeq = ++infoRefreshSeq;\n\tconst info = await backend.info();");
		const jsonEdSrc = readSrc("src/view/settings/SettingsJsonEditor.tsx");
		expect(jsonEdSrc).toContain("const savedScope = props.scope;");
		expect(jsonEdSrc).toContain("await props.onSaved(savedScope, prevEffectiveModel);");
		expect(jsonEdSrc).toContain("if (preserveDraftAfterEditSeq === undefined || editSeq === preserveDraftAfterEditSeq)");
		const settingsSrc = readSrc("src/view/Settings.tsx");
		expect(settingsSrc).toContain("if (layers().user.lspPath !== prevLsp) await restartLsp();");
		expect(settingsSrc).toContain("resetChatSession();");
		expect(settingsSrc.indexOf("resetChatSession();")).toBeLessThan(settingsSrc.indexOf("if (layers().user.lspPath !== prevLsp) await restartLsp();"));
		expect(storeSrc.indexOf("if (!turnMatches) return;")).toBeLessThan(storeSrc.indexOf("turns.event(type, d);"));
		expect(storeSrc).toContain('if (channel === "automation") log(message, "agent", "info");');
		expect(storeSrc).toContain("export const currentModel = () => {\n\tconst configured = state.settings.agentModel;");
		expect(storeSrc).toContain("export const currentModelNow = () => {");
		expect(storeSrc).toContain("turns.rebind(prevSid, eventSid);");
		expect(stateSrc).toContain("resetChatSession(false);");
		expect(agentSrc).toContain("releasePreparing?.();\n\tconst reply = await ask(");
		expect(bunAgentSrc).toContain("waiter.abort?.abort();\n\t\t\t\t\twaiter.resolve(\"failed\");");
		const planRunSrc = readSrc("src/view/plan/run.ts");
		expect(planRunSrc).toContain("const saved = await save(key, { format: false });\n\t\t\t\t\tif (!active()) return;");
		expect(planRunSrc).toContain("await backend.write(file, final);\n\t\t\t\t\t} catch (err) {\n\t\t\t\t\t\tif (!active()) return;");
		const tidySrc = readSrc("src/view/agent/tidy.ts");
		expect(tidySrc).toContain("const saved = await save(key, { format: false });\n\t\t\t\tif (stillActive && !stillActive()) return;");
		expect(tidySrc).toContain("await backend.write(noteFile, content);\n\t} catch (err) {\n\t\tif (stillActive && !stillActive()) return;");

		// Round 5 behavioral test: Turns.rebind() switches live tracking from stale pre-bound session to backend fallback session.
		const interrupted: string[] = [];
		const turns = new Turns(async (sid) => {
			interrupted.push(sid);
		});
		turns.begin("ses_stale");
		turns.rebind("ses_stale", "ses_fresh");
		const stopRes = await turns.stop();
		expect(stopRes).toBe("stopped");
		expect(interrupted).toEqual(["ses_fresh"]);
		turns.end();

		// Stop pressed BEFORE fallback session arrives immediately interrupts the fallback session on rebind.
		interrupted.length = 0;
		turns.begin("ses_stale2");
		await turns.stop();
		expect(interrupted).toEqual(["ses_stale2"]);
		turns.rebind("ses_stale2", "ses_fresh2");
		expect(interrupted).toEqual(["ses_stale2", "ses_fresh2"]);
		turns.end();
	});
});
