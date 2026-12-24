// The chart supplies the cases: every path through its decisions is one. The agent writes
// them as an SSL test script for you to run in STARLIMS (skill ssl-unit-test), checked and
// reviewed like anything else it writes. Nothing here runs SSL, and the review says so.
import { snapshot, untrack } from "solid-js";
import { backend, fileExists } from "../backend";
import { agent, budgetNow, checkedTurnLevel, currentModelNow, start } from "../agent/store";
import { editsIn, mendPrompt } from "../agent/logic";
import { fenced, pickPrimarySslBlock } from "../agent/tidy";
import { analyzeStrictly, UNKNOWN_CALL } from "../lsp/strict";
import { describedTables, tablesSaid } from "../../shared/schemaIndex";
import { foundSaid, openReview, refreshSslProposalChecks, type Check } from "../editor/Review";
import { monaco } from "../editor/monaco";
import { session } from "../lsp/session";
import { room } from "../../shared/contextBudget";
import { cut, ticketForFile } from "../../shared/workContext";
import { docs } from "../project";
import { catalogsKeptFor, workPrompt } from "../projectDocs";
import { applyText, canonical, documents, historyChanged, isPathReadOnly, notify, openFile, setState, state, workspaceKey, workspaceResetEpoch } from "../state";
import { baseName, joinPath } from "../../shared/paths";
import { TEMPLATES } from "../../shared/houseStyle";
import { diagnosticFixHint, fallbackSkillPrompt } from "../../shared/sslStarterPack";
import { MAX_ATTEMPTS, modelIsLocal, patternsFrom, placeholderIn, placeOf, procedureText, retryPrompt, sameText, scriptProblem } from "./build";
import { affectedPathsForNodes, builtOf, changesSince, MAX_PATHS, pathsMissing, planPaths, recordTests, targetedTestsPrompt, testsPrompt } from "./built";
import { scriptCallName } from "../../shared/callPath";
import { driftFor, resolvePlanScriptPath } from "./drift";
import { read, readScript, spansIn } from "./buildRun";
import type { Plan } from "./model";
import { askAgent, begin, createPaidTurnGuard, currentAssistEpoch, planOf, readOnlyPlanMessage, readPlanDoc, savePlan, specPath, updateAssist } from "./run";

const TOOL_LIMIT = 2;

/** Beside the code it tests: Release.plan.json with Sample/Release.ssl gives Sample/ReleaseTests.ssl. */
function testFile(path: string, plan: Plan) {
	const script = builtOf(plan)!.units[0]!.script;
	const at = Math.max(script.lastIndexOf("/"), script.lastIndexOf("\\"));
	return `${script.slice(0, at + 1)}${baseName(path).replace(/\.plan\.json$/i, "")}Tests.ssl`;
}

async function codeUnderTest(
	plan: Plan,
	root: string,
	startWs = workspaceKey(),
	startEpoch = untrack(workspaceResetEpoch),
) {
	const code: { name: string; callAs: string; text: string }[] = [];
	const stillHere = () =>
		snapshot(state).workspace?.root === root &&
		workspaceKey() === startWs &&
		untrack(workspaceResetEpoch) === startEpoch;
	for (const unit of builtOf(plan)!.units) {
		if (!stillHere()) return [];
		if (scriptProblem(unit.script) || !resolvePlanScriptPath(root, unit.script)) continue;
		const text = await readScript(unit.script, root);
		if (!stillHere()) return [];
		const found = text === null ? null : procedureText(text, await spansIn(text), unit.name);
		if (!stillHere()) return [];
		if (!found) continue;
		code.push({ name: unit.name, callAs: `${scriptCallName(unit.script, snapshot(state).project?.code ?? "")}.${unit.name}`, text: found });
	}
	return code;
}

const faultsOf = (reading: Awaited<ReturnType<typeof read>>) => reading.findings.filter((f) => f.severity <= 2);

/** True when what is wrong is what the language server found, each on its line: a few edits, where writing it all again takes a minute or two. */
function onlyFindings(reading: Awaited<ReturnType<typeof read>>, problems: number) {
	const faults = faultsOf(reading);
	const said = new Set(reading.edges.filter((e) => !e.resolved && faults.some((f) => f.message.includes(`'${e.target}'`))).map((e) => e.target));
	return faults.length > 0 && problems === faults.length + said.size;
}

function problemsIn(code: string | null, reading: Awaited<ReturnType<typeof read>> | null, count: number): string[] {
	if (!code || !reading) return ["Your reply had no ```ssl block, so nothing was written."];
	const problems = faultsOf(reading)
		.map((f) => {
			const hint = diagnosticFixHint(f.code);
			return `${placeOf(f.line, code)}: ${f.code ?? "finding"}: ${f.message}${hint ? ` (Hint: ${hint})` : ""}`;
		});
	const placeholder = placeholderIn(code);
	if (placeholder) problems.push(`This is a placeholder, not a test: ${placeholder}`);
	if (!reading.symbols.some((s) => s.name.toLowerCase() === "runtests")) problems.push("The script has no RunTests procedure.");
	const missing = pathsMissing(code, count);
	if (missing.length) problems.push(`Nothing says it tests ${missing.map((n) => `Path ${n}`).join(", ")}: each test's first comment says which path it covers.`);
	for (const target of new Set(reading.edges.filter((e) => !e.resolved).map((e) => e.target))) problems.push(`It calls ${target}, which does not exist in the workspace.`);
	return problems;
}

export function writeTests(path: string) {
	return runTestsWrite(path, false);
}

/**
 * Targeted update mode for an existing `<Plan>Tests.ssl` (ADR 0057): reads the existing script,
 * identifies journeys touching `nodeIds` (or changed/added/drifted nodes when omitted), and asks
 * the agent to update/add only those procedures while preserving unaffected passing tests.
 */
export function updateAffectedTests(path: string, nodeIds?: readonly string[]) {
	return runTestsWrite(path, true, nodeIds);
}

function runTestsWrite(path: string, targeted: boolean, explicitNodeIds?: readonly string[]) {
	const ro = readOnlyPlanMessage(path, targeted ? "update tests for this plan" : "write tests for this plan");
	if (ro) return Promise.resolve(notify(ro, "error"));
	return begin(path, "tests", async () => {
		const epoch = currentAssistEpoch();
		const root = snapshot(state).workspace?.root;
		const startWs = workspaceKey();
		const startResetEpoch = untrack(workspaceResetEpoch);
		if (!root) return;
		const active = () =>
			epoch === currentAssistEpoch() &&
			snapshot(state).workspace?.root === root &&
			workspaceKey() === startWs &&
			untrack(workspaceResetEpoch) === startResetEpoch;
		const plan = planOf(path);
		if (!plan) return notify("Fix the plan's text first.");
		const built = builtOf(plan);
		if (!built?.units.length) return notify("Accept a build first: the tests are written from its code.");
		const badUnit = built.units.find((u) => Boolean(scriptProblem(u.script)));
		if (badUnit) return notify(`Cannot read ${badUnit.script} for tests: ${scriptProblem(badUnit.script)}.`, "error");
		const recordedTestScript = built.tests?.script?.trim();
		const file = targeted && recordedTestScript && !scriptProblem(recordedTestScript) ? recordedTestScript : testFile(path, plan);
		// It goes beside the code it tests, wherever the plan's record says that is: held to what a build may write.
		const why = scriptProblem(file);
		if (why) return notify(`The tests cannot be written to ${file}: ${why}.`, "error");
		const roTarget = readOnlyPlanMessage(path, `write tests to ${file}`, joinPath(root, file));
		if (roTarget) return notify(roTarget, "error");
		const allPathsResult = planPaths(plan);
		const { paths, truncated } = allPathsResult;
		if (!paths.length) return notify("Nothing leads from a start through this chart.");
		const existingBefore = targeted ? await readScript(file, root) : null;
		if (!active()) return;
		const useTargeted = Boolean(targeted && existingBefore && existingBefore.trim().length > 0);
		if (snapshot(agent).status.state !== "ready") await start();
		if (!active()) return;
		const opencode = snapshot(agent).status;
		if (opencode.state !== "ready") return notify(opencode.message || "opencode is not ready, so tests cannot be written.", "error");
		const rawSkills = await backend.agent("skills", []).catch(() => []);
		if (!active()) return;
		const skills = Array.isArray(rawSkills)
			? rawSkills.map((s) => (s as { id?: string } | null)?.id ?? "").filter(Boolean)
			: [];
		const hasTestSkill = skills.some((s) => s.toLowerCase() === "ssl-unit-test");
		const testSkills = hasTestSkill ? ["ssl-unit-test"] : [];
		const testSkillFallback = hasTestSkill ? "" : (fallbackSkillPrompt("ssl-unit-test") ?? "");
		if (!hasTestSkill) {
			notify("Using built-in ssl-unit-test guidance (install the SSL Starter Pack in Customizations to customize it).");
		}
		const ensurePaid = createPaidTurnGuard(useTargeted ? "Update affected tests" : "Write tests", MAX_ATTEMPTS, active);
		if (!(await ensurePaid(MAX_ATTEMPTS))) return;
		updateAssist(path, { progress: "Reading the code under test…" });
		const code = await codeUnderTest(plan, root, startWs, startResetEpoch);
		if (!active()) return;
		if (!code.length) return notify("The procedures this chart built are not there now.");
		const specText = await readPlanDoc(specPath(path));
		const spec = specText ? specText.split("\n## Units")[0]!.trim() : "";
		if (!active()) return;
		const ticketKey = (typeof plan.ticket === "string" && plan.ticket.trim()) || ticketForFile(docs(), path, root);
		const work = ticketKey ? await workPrompt(ticketKey, { specs: false, plans: false, budget: budgetNow() }).catch(() => null) : null;
		if (!active()) return;
		// A test writes its own rows, so it needs the columns, and those the rows of another table ask for.
		const tables = tablesSaid(await describedTables(`${code.map((c) => c.text).join("\n")}\n${spec}`, docs(), budgetNow(), readPlanDoc));
		if (!active()) return;
		let rawBase: string;
		let affectedNumbers: number[] = [];
		if (useTargeted && existingBefore) {
			const changes = changesSince(plan);
			const uri = (documents.get(canonical(path)) ?? documents.get(path))?.model.uri.toString();
			const driftNodes = driftFor(uri).items.map((d) => d.node).filter((id): id is string => Boolean(id));
			const targetNodes =
				explicitNodeIds && explicitNodeIds.length
					? [...explicitNodeIds]
					: [...new Set([...changes.changed, ...changes.added, ...driftNodes])];
			affectedNumbers = affectedPathsForNodes(plan, targetNodes, allPathsResult).pathNumbers;
			if (!affectedNumbers.length) affectedNumbers = paths.map((_, idx) => idx + 1);
			rawBase = targetedTestsPrompt(
				plan,
				baseName(file),
				cut(existingBefore, room(18_000, budgetNow())),
				affectedNumbers,
				paths,
				code,
				spec,
				patternsFrom(TEMPLATES),
				testSkillFallback,
				tables,
			);
		} else {
			rawBase = testsPrompt(plan, baseName(file), paths, code, spec, patternsFrom(TEMPLATES), testSkillFallback, tables);
		}
		const base = work ? `${rawBase}\n\n${work.text}` : rawBase;
		let prompt = base;
		let best: string | null = null;
		let reading: Awaited<ReturnType<typeof read>> | null = null;
		let problems: string[] = [];
		/** The script whose findings the next reply mends with edits, where nothing else is wrong with it. */
		let mending: string | null = null;
		for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
			if (!active()) return;
			if (!(await ensurePaid(MAX_ATTEMPTS - attempt + 1))) return;
			const turnTitle = useTargeted
				? `Update affected tests (try ${attempt} of ${MAX_ATTEMPTS})`
				: `Write the tests (try ${attempt} of ${MAX_ATTEMPTS})`;
			const reply = await askAgent(path, turnTitle, prompt, testSkills, TOOL_LIMIT, checkedTurnLevel());
			if (!active()) return;
			if (reply === null) {
				problems = ["The agent did not finish its turn."];
				continue;
			}
			const attemptCode: string | null = mending ? editsIn(mending, reply, true) || null : (pickPrimarySslBlock(fenced(reply, "ssl"), "") ?? null);
			const attemptReading: Awaited<ReturnType<typeof read>> | null = attemptCode ? await read(attemptCode) : null;
			if (!active()) return;
			const found = problemsIn(attemptCode, attemptReading, paths.length);
			if (mending && (!attemptCode || found.length >= problems.length)) {
				// Edits that did no good are left out, and the last try writes the script again.
				mending = null;
				prompt = retryPrompt(base, best, problems);
				continue;
			}
			problems = found;
			if (attemptCode) (best = attemptCode), (reading = attemptReading);
			if (!problems.length) break;
			mending = attemptCode && attemptReading && onlyFindings(attemptReading, problems.length) ? attemptCode : null;
			if (mending) {
				const faults = faultsOf(attemptReading!);
				const functions = faults.some((f) => f.code === UNKNOWN_CALL) ? await backend.sslFunctions().catch(() => null) : null;
				if (!active()) return;
				prompt = mendPrompt(mending, faults, functions);
			} else prompt = retryPrompt(base, attemptCode, problems);
		}
		if (!active()) return;
		if (!best || !reading) return notify(`The agent did not write a test script: ${problems[0] ?? "it gave no code."}`, "error");
		const proposed = await session.formatText(best, { tabSize: 4, insertSpaces: false }).catch(() => best!);
		if (!active()) return;
		const missing = pathsMissing(best, paths.length);
		const unresolved = [...new Set(reading.edges.filter((e) => !e.resolved).map((e) => e.target))];
		// A model opencode does not list was called a local one here (`?? true`). What is not known to be local is not
		// called local (`modelIsLocal`); with no model chosen opencode takes a local one, or refuses the turn.
		const model = currentModelNow();
		const local = !model || modelIsLocal(snapshot(agent).models, model, snapshot(state).settings.agentOwnModels);
		const checks: Check[] = [
			{ label: "A test for every path", ok: !missing.length, detail: missing.length ? `nothing for ${missing.map((n) => `Path ${n}`).join(", ")}` : `${paths.length} ${paths.length === 1 ? "path" : "paths"}` },
			...(truncated ? [{ label: "Every path was asked for", ok: false, detail: `the chart has more than ${MAX_PATHS} paths; these are the first` }] : []),
			{ label: "Every call resolves", ok: !unresolved.length, detail: unresolved.length ? unresolved.join(", ") : undefined },
			{ label: "No errors", ok: !reading.findings.some((f) => f.severity === 1), detail: foundSaid(reading.findings) },
			{ label: "These tests have not been run", ok: null, detail: "SSL Studio cannot run SSL. Call RunTests in STARLIMS and read the server log." },
			...(local ? [{ label: "A draft from a local model", ok: null, detail: "check that each test really tests its path" }] : []),
		];
		/**
		 * Offers `text` for review against the test script as it reads at that moment. Accepting replaces the whole of
		 * the script, and used to do so with whatever it had come to hold while the review stood open: what was typed
		 * there meanwhile was written over. Accepted over a script that has changed, nothing is written, and the same
		 * text is offered again against the script as it now is. It is not asked for again: that is a turn of the
		 * model. `shown`: wait until the review is up, for a review that takes the place of the one being accepted.
		 */
		const offer = async (text: string, shown = false): Promise<void> => {
			const existing = await readScript(file, root);
			if (!active()) return;
			const again = async (final: string) => {
				notify(`${file} has changed since this review was opened, so nothing was written. The review now shows the tests against the script as it is.`);
				await offer(final, true);
			};
			const fullTarget = joinPath(root, file);
			const reviewNote = problems.length
				? `The agent did not get these right in ${MAX_ATTEMPTS} tries:\n\n${problems.map((p) => `- ${p}`).join("\n")}`
				: undefined;
			const opened = openReview({
				title: `Tests: ${file}`,
				path: fullTarget,
				original: existing ?? "",
				proposed: text,
				language: "ssl",
				checks,
				note: reviewNote,
				noteTitle: "What the agent did not get right",
				acceptLabel: existing === null ? "Accept and create the file" : "Accept into the editor",
				onRefreshChecks: async (nextText) => {
					const refreshed = await analyzeStrictly(nextText, baseName(fullTarget), existing ?? "").catch(() => null);
					return refreshSslProposalChecks(checks, refreshed, false);
				},
				onFixWithAgent: (editedProposed, live) => {
					void import("../agent/Agent").then((m) =>
						m.draftFixWithAgent({
							path: fullTarget,
							title: `Tests: ${file}`,
							checks: live?.checks ?? checks,
							proposed: editedProposed,
							language: "ssl",
							note: live ? live.note : reviewNote,
							attachPath: existing !== null,
						}),
					);
				},
				onAccept: async (final) => {
					if (!active()) return;
					const full = joinPath(root, file);
					if (isPathReadOnly(full, snapshot(state).workspace) || isPathReadOnly(path, snapshot(state).workspace)) {
						throw new Error(readOnlyPlanMessage(path, `write ${file}`, full) ?? `${file} is in a read-only workspace folder.`);
					}
					if (!planOf(path)) await openFile(path, { duringReview: true });
					if (!active()) return;
					const now = await readScript(file, root);
					if (!active()) return;
					if (!sameText(now, existing)) return again(final);
					if (now === null) {
						// No script when the review opened, and none that reads now. One that is there is not written over.
						const exists = await fileExists(full);
						if (!active()) return;
						if (exists) throw new Error(`${file} is there, and could not be read, so nothing was written`);
						if (isPathReadOnly(full, snapshot(state).workspace)) {
							throw new Error(readOnlyPlanMessage(path, `create ${file}`, full) ?? `${file} is in a read-only workspace folder.`);
						}
						await backend.write(full, final);
						if (!active()) return;
						historyChanged.fire(canonical(full));
						setState((s) => {
							s.treeVersion += 1;
						});
						void catalogsKeptFor([full]);
						await openFile(full);
					} else {
						await openFile(full);
						if (!active()) return;
						// From here to the edit nothing is waited for: the text is looked at once more, as it stands in the
						// buffer. A script that could not be opened used to be reported as written, and recorded in the plan
						// as its tests, though nothing had been written.
						const doc = documents.get(canonical(full)) ?? documents.get(full);
						if (!doc || doc.model.isDisposed()) throw new Error(`${file} could not be opened, so nothing was written`);
						if (doc.binary) throw new Error(`${file} is open as a binary file, so nothing was written`);
						if (!sameText(doc.model.getValue(), existing)) return again(final);
						if (!applyText(monaco.Uri.file(full).fsPath, final)) throw new Error(`${file} could not be opened, so nothing was written`);
					}
					if (!active()) return;
					const latest = planOf(path);
					// Against `plan`, which the paths and the prompt were taken from, not the plan as it is by now.
					if (latest && !savePlan(path, recordTests(latest, file, plan))) {
						notify(`Wrote ${file}, but could not record it on the plan.`, "error");
						return;
					}
					notify(`Wrote ${file}. These tests have not been run: run them in STARLIMS.`);
				},
			});
			if (shown) await opened;
		};
		await offer(proposed);
	});
}
