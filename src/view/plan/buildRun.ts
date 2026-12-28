// Planning mode's stages 4 and 5 (docs/PLANNING-MODE.md): the agent builds from an
// approved spec, one unit at a time and without stopping, and you review the result.
// Nothing is written while it runs: results collect in a pending change set, kept in
// `.ssl-studio/plans/`, so closing the app loses nothing, paid work included.
import { snapshot, untrack } from "solid-js";
import { backend, fileExists } from "../backend";
import { agent, budgetNow, checkedTurnLevel, currentModelNow, interrupt, start } from "../agent/store";
import { fenced, pickPrimarySslBlock } from "../agent/tidy";
import { ask as askUser, choose } from "../dialogs";
import { foundSaid, openReview, refreshSslProposalChecks, type Check } from "../editor/Review";
import { monaco } from "../editor/monaco";
import { measure } from "../editor/textmate";
import { session } from "../lsp/session";
import { analyzeStrictly } from "../lsp/strict";
import { cut, ticketForFile } from "../../shared/workContext";
import { docs } from "../project";
import { catalogsKeptFor, workPrompt } from "../projectDocs";
import { applyText, canonical, documents, historyChanged, isPathReadOnly, isPrimaryReadOnly, notify, openFile, setState, state, workspaceKey, workspaceResetEpoch } from "../state";
import { baseName, joinPath, relativeTo } from "../../shared/paths";
import { TEMPLATES } from "../../shared/houseStyle";
import { fallbackSkillPrompt } from "../../shared/sslStarterPack";
import { builtInLine, hashText, nameIn, planHash, planHashMatches, specHash, USUAL_BUILT_INS } from "./assist";
import { describeElement } from "../panels/Reference";
import { assembleScript, bannerFor, cutShort, DEFAULT_TOKEN_BUDGET, givenFromAccepted, giveTo, isGiven, judgeUnit, MAX_ATTEMPTS, mendRun, modelIsLocal, namedByOpinion, newRun, nextCostBudget, nextStep, opinionIn, overBudget, patternsFrom, procedureSpans, procedureText, questionIn, raiseBudget, readCostBudget, readSpecFile, requeueRunning, requiredCalls, retryPrompt, reviewPrompt, reviewStale, runFileName, sameText, scopeRunUnits, scriptOf, scriptProblem, sendBackWith, settleAccepted, shownOf, spentUp, stillShown, takeBack, takenBack, textPrint, unbudgeted, unbuiltNodes, unitPrompt, unitsToReview, unwritableUnit, type BuildRun, type BuildScope, type BuildUnit, type Edge } from "./build";
import { builtOf, changeText, classifyUnits, nodePrints, recordBuilt, settleBuilt } from "./built";
import { driftFor, placedIn, resolvePlanScriptPath, withTimeout } from "./drift";
import type { Plan } from "./model";
import { askAgent, begin, currentAssistEpoch, latestAssistOf, planOf, procedureCalled, readOnlyPlanMessage, readPlanDoc, savePlan, specPath, survey, updateAssist } from "./run";
import { callFrom } from "../../shared/callPath";
import { room } from "../../shared/contextBudget";

export { bannerFor };

const stopping = new Set<string>();
/**
 * The run each build under way is working on, by plan. A build keeps its own copy of the run and publishes it
 * after every step, so a change made to the stored run meanwhile was written over by the build's next step: an
 * answer typed for a stuck unit while the other units were still being built was lost, and the unit never came
 * back into the queue. What is changed during a build is changed in the build's own copy (`mutate`).
 */
const building = new Map<string, BuildRun>();
/** Tool calls in a turn before it is stopped. Nothing here needs any; a skill may take one to load. */
const TOOL_LIMIT = 2;

/**
 * What a second opinion reads of a run, as one short print: each unit that has passed, with its script and its
 * code. A run keeps the print its opinion was last asked about (`reviewOf`, saved in the run's file beside the
 * opinion), and the opinion is asked for when the two differ, and only then.
 *
 * The rule before this was "ask when this call built something, or the run has no opinion", and it failed both
 * ways. An opinion that came back empty, or whose turn failed, left the run with none, so every "Carry on
 * building" click on a finished build asked again: a turn of the model, and its cost, each time. And a unit that
 * passed in a call which then stopped was never read: the next call found nothing left to build, had built
 * nothing itself, and showed the opinion written before that unit as the second opinion on it.
 */
const passedPrint = (units: readonly BuildUnit[], plan: Plan) => hashText(JSON.stringify(units.filter((u) => u.status === "passed").map((u) => [u.name, scriptOf(u, plan), u.code ?? ""])));

/**
 * The second opinion as a review shows it. One asked about fewer units than have passed by now is said to be:
 * a build that stopped, or reached its budget, after more had passed is reviewed with the opinion it has. An
 * opinion from before the run kept what it was asked about is shown as it always was.
 */
function opinionNote(run: BuildRun, plan: Plan): string | undefined {
	if (!run.review) return undefined;
	const asked = run.reviewOf;
	const older = asked !== undefined && asked !== passedPrint(run.units, plan);
	return `${older ? "A second opinion from earlier in this build, which may be wrong. It has not read what was built since" : "A second opinion, which may be wrong"}:\n\n${run.review}`;
}

export const runFile = (path: string, root = snapshot(state).workspace?.root ?? "") =>
	joinPath(root, ".ssl-studio", "plans", runFileName(relativeTo(root, path)));
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** The save of each run's file that is under way: the next one waits for it. */
const saving = new Map<string, Promise<unknown>>();

function publish(
	path: string,
	run: BuildRun | null,
	expectedRoot?: string,
	expectedEpoch?: number,
	expectedWsKey?: string | null,
	expectedResetEpoch?: number,
): boolean {
	const resetEpochNow = untrack(workspaceResetEpoch);
	if (expectedEpoch !== undefined && expectedEpoch !== currentAssistEpoch()) return false;
	if (expectedResetEpoch !== undefined && expectedResetEpoch !== resetEpochNow) return false;
	const ws = snapshot(state).workspace;
	const root = ws?.root;
	const wsKeyNow = workspaceKey();
	if (!root || (expectedRoot && root !== expectedRoot) || (expectedWsKey && wsKeyNow !== expectedWsKey)) return false;
	const file = runFile(path, root);
	if (isPathReadOnly(path, ws) || isPrimaryReadOnly(ws) || isPathReadOnly(file, ws)) return false;
	updateAssist(path, { run: run && plain(run) });
	// One save of a file at a time, in the order they were asked for. A build says where it stands several times in
	// a moment, and two writes of one file at once got in each other's way: one of them failed, and the file could
	// be left holding an older state than the last, or one that does not read, which loses the build's progress.
	const text = JSON.stringify(run, null, 1);
	const epochAtWrite = expectedEpoch ?? currentAssistEpoch();
	const wsKeyAtWrite = expectedWsKey ?? wsKeyNow;
	const resetAtWrite = expectedResetEpoch ?? resetEpochNow;
	const next = (saving.get(file) ?? Promise.resolve())
		.then(() => {
			const curWs = snapshot(state).workspace;
			if (
				epochAtWrite !== currentAssistEpoch() ||
				resetAtWrite !== untrack(workspaceResetEpoch) ||
				curWs?.root !== root ||
				workspaceKey() !== wsKeyAtWrite ||
				isPathReadOnly(path, curWs) ||
				isPrimaryReadOnly(curWs) ||
				isPathReadOnly(file, curWs)
			) {
				return;
			}
			return backend.write(file, text);
		})
		.catch(() => {
			if (
				epochAtWrite === currentAssistEpoch() &&
				resetAtWrite === untrack(workspaceResetEpoch) &&
				snapshot(state).workspace?.root === root &&
				workspaceKey() === wsKeyAtWrite
			) {
				notify("Could not save the build's progress.", "error");
			}
		});
	saving.set(file, next);
	return true;
}

/** Clears per-workspace build state (`building`, `stopping`, unread notices) on workspace switch. */
export function resetBuildRuns() {
	building.clear();
	stopping.clear();
	unread.clear();
}

/** Run files that could not be read, and were said to be: said once each, not every time the plan comes to the front. */
const unread = new Set<string>();
/** A run's file that holds something, and nothing a build can be taken up from. A discarded build's file holds `null`, and says nothing. */
function notARun(file: string, root: string) {
	if (unread.has(file)) return;
	unread.add(file);
	notify(`The build's saved progress in ${relativeTo(root, file)} could not be read, so it was not taken up. A new build starts afresh.`, "error");
}

/**
 * The units of a run whose script reads again as it did before they were accepted into the editor (`takenBack`).
 * Nothing is read, and nothing waited for, where no unit was accepted that way.
 */
async function unitsTakenBack(run: BuildRun, plan: Plan, root: string): Promise<BuildUnit[]> {
	const held = run.units.filter((u) => u.status === "passed" && isGiven(u, plan) && Array.isArray(u.was) && u.was.length);
	const texts = new Map<string, string | null>();
	for (const script of new Set(held.map((u) => scriptOf(u, plan)))) texts.set(script, await readScript(script, root));
	return held.filter((u) => takenBack(u.was, texts.get(scriptOf(u, plan)) ?? null));
}

const scriptsOf = (units: readonly BuildUnit[], plan: Plan) => [...new Set(units.map((u) => scriptOf(u, plan)))];
const TAKEN_BACK = (scripts: string[]) => `${scripts.join(", ")} no longer ${scripts.length === 1 ? "holds" : "hold"} what was accepted: the change was undone, or closed without saving. ${scripts.length === 1 ? "It is" : "They are"} offered for review again.`;

/**
 * Looks at each script accepted into the editor, and offers for review again the ones that no longer hold what
 * they were given. Accepting is an undoable edit of a buffer, not a save: undone, or closed without saving, the
 * code was gone, and the run still said "accepted", so the script could never be reviewed again and the plan was
 * recorded as built with it the next time it was opened. Asked whenever the plan's assistant comes up (`loadRun`)
 * and before a review opens.
 */
export async function recheckAccepted(path: string) {
	const epoch = currentAssistEpoch();
	const root = snapshot(state).workspace?.root;
	const startWs = workspaceKey();
	const startResetEpoch = untrack(workspaceResetEpoch);
	const run = latestAssistOf(path).run;
	const plan = planOf(path);
	if (!root || !run || !plan) return;
	const gone = await unitsTakenBack(run, plan, root);
	if (!gone.length || epoch !== currentAssistEpoch() || snapshot(state).workspace?.root !== root || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startResetEpoch) return;
	const prints = new Set(gone.map((u) => u.given!));
	if (mutate(path, (r) => takeBack(r, prints, plan))) notify(TAKEN_BACK(scriptsOf(gone, plan)));
}

/** Picks a run back up when its plan opens. A unit caught mid-turn goes back to waiting. */
export async function loadRun(path: string) {
	const epoch = currentAssistEpoch();
	const root = snapshot(state).workspace?.root;
	const startWs = workspaceKey();
	const startResetEpoch = untrack(workspaceResetEpoch);
	if (!root) return;
	// A run already taken up is not read again. Whether its accepted scripts still hold their code is: this is
	// called each time the plan's assistant comes up, which is when "Review" is offered or is not.
	if (latestAssistOf(path).run) return recheckAccepted(path);
	const file = runFile(path, root);
	const text = await backend.read(file).then(
		(f) => f.text,
		() => null,
	);
	if (!text || epoch !== currentAssistEpoch() || snapshot(state).workspace?.root !== root || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startResetEpoch || latestAssistOf(path).run) return;
	try {
		const raw: unknown = JSON.parse(text);
		if (raw === null) return;
		// Tokens, cost and budget are not taken on trust (`mendRun`), nor is anything else a build goes by.
		const mended = mendRun(raw);
		if (!mended) return notARun(file, root);
		const plan = planOf(path);
		if (!plan || !planHashMatches(mended.planHash, plan)) return;
		const run: BuildRun = {
			...mended,
			// What it was built from, for the record made when it is accepted (`BuildRun.prints`). It is of this plan, so these
			// are this plan's, whatever the file holds.
			prints: nodePrints(plan),
		};
		for (const unit of run.units) if (unit.status === "running") unit.status = "pending";
		if (run.status === "running") run.status = "stopped";
		givenFromAccepted(run, plan);
		// Accepted, and since undone or closed without saving: it is to be reviewed again, and is not recorded below.
		const gone = await unitsTakenBack(run, plan, root);
		// Scripts may have been read meanwhile: the folder, the run and the plan are looked at again.
		const still = planOf(path);
		if (epoch !== currentAssistEpoch() || snapshot(state).workspace?.root !== root || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startResetEpoch || latestAssistOf(path).run || !still || !planHashMatches(run.planHash, still)) return;
		if (gone.length) {
			takeBack(run, new Set(gone.map((u) => u.given!)), plan);
			publish(path, run, root, epoch, startWs, startResetEpoch);
			notify(TAKEN_BACK(scriptsOf(gone, plan)));
		} else {
			settleAccepted(run, plan);
			updateAssist(path, { run });
		}
		// Accepted, and the plan closed without saving its record: the code is still what was accepted.
		const recorded = new Set((builtOf(plan)?.units ?? []).map((u) => u.name.toLowerCase()));
		for (const script of run.accepted) if (run.units.some((u) => u.status === "passed" && isGiven(u, plan) && scriptOf(u, plan) === script && !recorded.has(u.name.toLowerCase()))) recordAccepted(path, script, run);
	} catch {
		// Not a run this version can read: a new build starts afresh.
		notARun(file, root);
	}
}

/** A script as it stands: its buffer if it is open, so accepted and unsaved work is built on, not overwritten. Confined to open workspace roots (`C3-1`). */
export function readScript(script: string, root = snapshot(state).workspace?.root): Promise<string | null> {
	if (!root) return Promise.resolve(null);
	const full = resolvePlanScriptPath(root, script);
	if (!full) return Promise.resolve(null);
	const doc = documents.get(canonical(full)) ?? documents.get(full);
	if (doc) return Promise.resolve(doc.binary || doc.model.isDisposed() ? null : doc.model.getValue());
	return backend.read(full).then(
		(f) => f.text,
		() => null,
	);
}

export const spansIn = async (text: string | null) => (text === null ? [] : procedureSpans(await session.scratchTree(text)));

type Reading = { findings: { code?: string; severity: number; message: string; line: number }[]; symbols: { name: string; parameters: string[] }[]; edges: Edge[]; size: { bytes: number; codeLines: number } };

/** What the language server makes of text that exists nowhere yet. */
export async function read(text: string): Promise<Reading> {
	const { diagnostics, symbols, timedOut } = await analyzeStrictly(text);
	// No answer is not a clean answer: said as a finding, so "no errors" cannot be read from silence.
	if (timedOut) diagnostics.push({ code: "server-timeout", severity: 1, message: "The language server did not answer, so this text was not checked. Try again.", line: 1 });
	const procedures: Reading["symbols"] = [];
	const walk = (list: monaco.languages.DocumentSymbol[]) =>
		list.forEach((s) => (s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method ? procedures.push({ name: s.name, parameters: (s.children ?? []).map((c) => c.name) }) : walk(s.children ?? [])));
	walk(symbols);
	return { findings: diagnostics, symbols: procedures, edges: await session.scratchCalls(text), size: { bytes: new TextEncoder().encode(text).length, codeLines: measure(text).codeLines } };
}

/** The model the next turn goes to: the one chosen, as the setting reads at this moment, or the one opencode takes when none is. */
const modelNow = () => snapshot(state).settings.agentModel || currentModelNow();
/** Whether this build's next turn would go to a model that may cost money, with no cost budget agreed to (`unbudgeted`). */
const noBudgetFor = (run: BuildRun) => unbudgeted(run, snapshot(agent).models, modelNow(), snapshot(state).settings.agentOwnModels);

/** The usual built-ins in the language server's words. What it does not answer is left out: nothing here is written down in the app. */
export async function builtInsSaid(root: string): Promise<string> {
	const lines: string[] = [];
	for (const name of USUAL_BUILT_INS) {
		const line = builtInLine(await describeElement(name, root).catch(() => ""));
		if (line) lines.push(`- ${line}`);
	}
	return lines.join("\n");
}

const MAX_CALLEE_CHARS = 3000;

/**
 * The code of what a unit is said to call: what this run has built, else what stands in the workspace. A unit used
 * to be given the names alone, and took what each returns on a guess.
 */
async function calleesOf(unit: BuildUnit, plan: Plan, known: readonly BuildUnit[]): Promise<string> {
	const script = scriptOf(unit, plan);
	const codeFolder = snapshot(state).project?.code ?? "";
	const parts: string[] = [];
	let left = room(MAX_CALLEE_CHARS, budgetNow());
	for (const ref of new Set((Array.isArray(unit.calls) ? unit.calls : []).filter((c): c is string => typeof c === "string" && Boolean(c.trim())))) {
		const name = ref.trim().split(".").at(-1)!.toLowerCase();
		const mine = known.find((u) => u.name.toLowerCase() === name && u.code);
		const at = mine ? { call: scriptOf(mine, plan) === script ? `DoProc("${mine.name}", {...})` : callFrom(scriptOf(mine, plan), mine.name, "procedure", codeFolder), code: mine.code! } : await procedureCalled(ref).catch(() => null);
		if (!at) continue;
		const call = "file" in at && at.file === script ? `DoProc("${ref.trim().split(".").at(-1)}", {...})` : at.call;
		const said = `${ref}${call && `, called here as ${call}`}:\n\`\`\`ssl\n${at.code}\n\`\`\``;
		if (said.length > left) continue;
		left -= said.length;
		parts.push(said);
	}
	return parts.join("\n");
}

async function buildUnit(path: string, root: string, runEpoch: number, startWs: string | null, startResetEpoch: number, plan: Plan, spec: string, run: BuildRun, unit: BuildUnit, callable: string, skills: string[], skillGuidance = "", builtIns = "") {
	const active = () =>
		runEpoch === currentAssistEpoch() &&
		snapshot(state).workspace?.root === root &&
		workspaceKey() === startWs &&
		untrack(workspaceResetEpoch) === startResetEpoch;
	if (!active()) return;
	unit.status = "running";
	delete unit.problems;
	publish(path, run, root, runEpoch, startWs, startResetEpoch);
	const script = scriptOf(unit, plan);
	const existing = await readScript(script, root);
	if (!active()) return;
	const spans = await spansIn(existing);
	if (!active()) return;
	const passed = run.units.filter((u) => u.status === "passed");
	const banner = bannerFor(plan);
	const others = passed.filter((u) => scriptOf(u, plan) === script);
	const without = assembleScript(existing, banner, others, plan, spans);
	const was = await read(without);
	if (!active()) return;
	// Taken away by hand since it was built: written again, as new.
	const current = unit.change && existing !== null ? procedureText(existing, spans, unit.name) : null;
	if (!current) delete unit.change;
	const known = run.units.filter((u) => u.status === "passed" || u.status === "kept");
	const ticketKey = (typeof plan.ticket === "string" && plan.ticket.trim()) || ticketForFile(docs(), path, root);
	const work = ticketKey ? await workPrompt(ticketKey, { specs: false, plans: false, budget: budgetNow() }).catch(() => null) : null;
	if (!active()) return;
	const callees = await calleesOf(unit, plan, known);
	if (!active()) return;
	const base = unitPrompt(plan, spec, unit, known, callable, patternsFrom(TEMPLATES), current ? changeText(plan, unit, current) : "", skillGuidance, { ...(work ? { work: work.text } : {}), ...(callees ? { callees } : {}), ...(builtIns ? { builtIns } : {}) });
	const units = run.units;
	let prompt = base;
	let problems: string[] = [];
	let code: string | null = null;
	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
		if (!active()) return;
		// The model can be changed between two tries of one unit. No try goes to one that may cost money before a
		// cost budget is agreed to: the unit waits, and the build stops and says why (`startBuild`).
		if (noBudgetFor(run)) {
			unit.status = "pending";
			return publish(path, run, root, runEpoch, startWs, startResetEpoch);
		}
		unit.attempts = attempt;
		const spent = latestAssistOf(path);
		const before = { tokens: spent.tokens, cost: spent.cost };
		const reply = await askAgent(path, `Build ${unit.name} (try ${attempt} of ${MAX_ATTEMPTS})`, prompt, skills, TOOL_LIMIT, checkedTurnLevel());
		if (!active()) return;
		const now = latestAssistOf(path);
		run.tokens += now.tokens - before.tokens;
		run.cost += now.cost - before.cost;
		if (stopping.has(path)) {
			unit.status = "pending";
			return publish(path, run, root, runEpoch, startWs, startResetEpoch);
		}
		if (reply === null) {
			// A dropped stream cannot recover the turn: it is simply asked again. Not past the budget, though: what the
			// turn cost is counted above, and this way round the loop used to skip the check further down, so three
			// turns that did not finish were all asked for, however far over the budget the first had gone.
			problems = ["The agent did not finish its turn."];
			if (cutShort(run, attempt)) {
				unit.status = "pending";
				return publish(path, run, root, runEpoch, startWs, startResetEpoch);
			}
			continue;
		}
		code = pickPrimarySslBlock(fenced(reply, "ssl"), existing ?? "") ?? null;
		const question = code ? null : questionIn(reply);
		if (question && !unit.answer) {
			unit.status = "stuck";
			unit.question = question;
			unit.problems = [`It needs your answer: ${question}`];
			return publish(path, run, root, runEpoch, startWs, startResetEpoch);
		}
		const assembled = code ? assembleScript(existing, banner, [...others, { ...unit, code }], plan, spans) : "";
		const withUnit = code ? await read(assembled) : null;
		if (!active()) return;
		problems = judgeUnit({
			unit,
			code,
			text: assembled,
			before: was.findings,
			after: withUnit?.findings ?? was.findings,
			existing: current ? was.symbols.filter((s) => s.name.toLowerCase() !== unit.name.toLowerCase()) : was.symbols,
			symbols: withUnit?.symbols ?? [],
			edges: withUnit?.edges ?? [],
			planned: units.map((u) => u.name),
			mustCall: session.supports("ssl/callGraph") ? requiredCalls(unit, plan, units) : [],
			size: withUnit?.size ?? was.size,
			limits: snapshot(state).settings.limits,
		});
		if (!problems.length) {
			const options = { tabSize: 4, insertSpaces: false };
			unit.code = await session.formatText(code!, options).catch(() => code!);
			if (!active()) return;
			unit.status = "passed";
			delete unit.draft;
			delete unit.opinion;
			// Its script may have been accepted already, with this unit stuck: it now has a unit to review again.
			settleAccepted(run, plan);
			return publish(path, run, root, runEpoch, startWs, startResetEpoch);
		}
		// Out of budget with tries still to come: it waits, and is not stuck (`cutShort`).
		if (cutShort(run, attempt)) {
			unit.status = "pending";
			return publish(path, run, root, runEpoch, startWs, startResetEpoch);
		}
		prompt = retryPrompt(base, code, problems);
	}
	if (unit.opinion && unit.draft) {
		// Sent back with a second opinion, and no better version came: the one that passed the checks stands.
		unit.code = unit.draft;
		unit.status = "passed";
		delete unit.draft;
		delete unit.opinion;
		notify(`${unit.name} could not be reworked, so its earlier version stands.`);
		settleAccepted(run, plan);
		return publish(path, run, root, runEpoch, startWs, startResetEpoch);
	}
	unit.status = "stuck";
	unit.problems = problems;
	if (code) unit.draft = code;
	publish(path, run, root, runEpoch, startWs, startResetEpoch);
}

async function secondOpinion(path: string, root: string, runEpoch: number, startWs: string | null, startResetEpoch: number, plan: Plan, spec: string, run: BuildRun) {
	const active = () =>
		runEpoch === currentAssistEpoch() &&
		snapshot(state).workspace?.root === root &&
		workspaceKey() === startWs &&
		untrack(workspaceResetEpoch) === startResetEpoch;
	if (!active()) return;
	const passed = run.units.filter((u) => u.status === "passed");
	if (!passed.length || overBudget(run)) return;
	const scripts: { path: string; text: string }[] = [];
	for (const script of new Set(passed.map((u) => scriptOf(u, plan)))) scripts.push({ path: script, text: assembleScript(null, "", passed.filter((u) => scriptOf(u, plan) === script), plan) });
	const spent = latestAssistOf(path);
	const before = { tokens: spent.tokens, cost: spent.cost };
	// Rebuilding part of a chart: the rest is not in front of the reader, so it is not asked about.
	const partial = run.units.some((u) => u.status === "kept" || u.change);
	const ticketKey = (typeof plan.ticket === "string" && plan.ticket.trim()) || ticketForFile(docs(), path, root);
	const work = ticketKey ? await workPrompt(ticketKey, { specs: false, plans: false, budget: budgetNow() }).catch(() => null) : null;
	if (!active()) return;
	const workContext = work?.text ? cut(work.text, budgetNow().total) : "";
	const known = await survey(plan, spec).catch(() => "");
	if (!active()) return;
	const review = reviewPrompt(plan, spec, scripts, partial ? passed.flatMap((u) => u.nodes ?? []) : undefined, known, workContext, run.units.filter((u) => u.status === "stuck" || u.status === "skipped").map((u) => u.name));
	// Of the units as they are asked about: a unit can be put back in the queue while the turn is out.
	const print = passedPrint(passed, plan);
	// A turn like any other: not asked of a model that may cost money while the build has no cost budget.
	if (noBudgetFor(run)) return notify(`The second opinion was not asked for: the model is now ${modelNow()}, which may cost money, and this build has no cost budget.`);
	const reply = await askAgent(path, "A second opinion", review, [], TOOL_LIMIT);
	if (!active()) return;
	const now = latestAssistOf(path);
	run.tokens += now.tokens - before.tokens;
	run.cost += now.cost - before.cost;
	// What was asked about is kept whatever came back, nothing at all and a turn that failed included: it was
	// asked, and paid for, and asking again is for when the build has changed (`passedPrint`). A turn you stopped
	// is not an answer, so carrying on asks it again.
	if (stopping.has(path)) delete run.reviewOf;
	else run.reviewOf = print;
	if (reply?.trim()) run.review = opinionIn(reply);
	else delete run.review;
}

/** True when `path` has a current approved `.plan.md` containing at least one unit mapped to `scope` (ADR 0057). */
export async function hasScopedSpecUnits(path: string, scope: BuildScope): Promise<boolean> {
	const plan = planOf(path);
	if (!plan) return false;
	const specText = await readPlanDoc(specPath(path));
	if (!specText || !planHashMatches(specHash(specText), plan)) return false;
	const { units, map } = readSpecFile(specText);
	if (!units.length) return false;
	const preview = newRun({ hash: planHash(plan), model: "", prints: nodePrints(plan), scope }, units, map);
	return scopeRunUnits(preview, plan, scope).matched.length > 0;
}

const sameScope = (a?: BuildScope, b?: BuildScope): boolean => {
	if (!a && !b) return true;
	if (!a || !b || a.kind !== b.kind) return false;
	return a.kind === "node" && b.kind === "node" ? a.nodeId === b.nodeId : a.kind === "stage" && b.kind === "stage" ? a.groupId === b.groupId : false;
};

/** Targeted single-step or single-stage build from an approved `.plan.md` (ADR 0057). */
export function startScopedBuild(path: string, scope: BuildScope) {
	return startBuild(path, scope);
}

/** Stage 4. Runs unattended from an approved plan doc, or carries on from where a run stopped. */
export function startBuild(path: string, scope?: BuildScope) {
	const initRoot = snapshot(state).workspace?.root;
	const ro = readOnlyPlanMessage(path, "build from this plan", initRoot ? runFile(path, initRoot) : undefined);
	if (ro) return Promise.resolve(notify(ro, "error"));
	/** What to do when this build is over, however it ends. Nothing, for a call that never became a build. */
	let ended = () => {};
	return begin(path, "build", async () => {
		const runEpoch = currentAssistEpoch();
		const root = snapshot(state).workspace?.root;
		const startWs = workspaceKey();
		const startResetEpoch = untrack(workspaceResetEpoch);
		if (!root) return;
		const active = () =>
			runEpoch === currentAssistEpoch() &&
			snapshot(state).workspace?.root === root &&
			workspaceKey() === startWs &&
			untrack(workspaceResetEpoch) === startResetEpoch;
		const plan = planOf(path);
		if (!plan) return notify("Fix the plan's text first.");
		const specText = await readPlanDoc(specPath(path));
		if (!active()) return;
		if (!specText) return notify("Write and approve a plan doc first.");
		const hash = planHash(plan);
		if (!planHashMatches(specHash(specText), plan)) return notify("The plan has changed since its plan doc was approved. Write the plan doc again first.");
		const { units, map } = readSpecFile(specText);
		if (!units.length && !builtOf(plan)) return notify("The plan doc lists nothing to build.");
		const priorNames = new Set((builtOf(plan)?.units ?? []).map((u) => u.name.toLowerCase()));
		let scopedCount = 0;
		const previewScopedUnits = (() => {
			if (!scope) return null;
			const probe = newRun({ hash, model: "", prints: nodePrints(plan), scope }, units, map);
			classifyUnits(probe, plan, driftFor((documents.get(canonical(path)) ?? documents.get(path))?.model.uri.toString()).moved);
			const res = scopeRunUnits(probe, plan, scope, priorNames);
			scopedCount = res.matched.length;
			return probe.units;
		})();
		if (scope && scopedCount === 0) {
			const label = scope.label?.trim() || (scope.kind === "node" ? scope.nodeId : scope.groupId);
			return notify(`No plan doc units are mapped to ${label}. Write the plan doc again or draft this in Agent.`);
		}
		// Before opencode is started or anything is asked: a script this build may not write (`scriptProblem`) or a
		// nested read-only target script / run file folder. A run already begun holds the scripts it was begun with,
		// so correcting the plan doc does not reach it.
		const cannotWrite = (units: Parameters<typeof unwritableUnit>[0], begun = false) => {
			const refused = unwritableUnit(units, plan);
			if (refused) {
				notify(`The build cannot write ${refused.script}, where ${refused.unit} is to go: ${refused.why}. ${begun ? "Discard this build, and correct" : "Correct"} the plan doc or the plan's target scripts.`, "error");
				return true;
			}
			const ws = snapshot(state).workspace;
			const roRun = readOnlyPlanMessage(path, "save build progress", runFile(path, root));
			if (roRun) {
				notify(roRun, "error");
				return true;
			}
			for (const unit of units) {
				if (unit.status === "kept") continue;
				const script = scriptOf(unit, plan);
				const full = resolvePlanScriptPath(root, script);
				if (!full) {
					notify(`The build cannot write ${script}: path is outside the open workspace or targets reserved metadata.`, "error");
					return true;
				}
				if (isPathReadOnly(full, ws)) {
					notify(readOnlyPlanMessage(path, `write ${script}`, full) ?? `${script} is in a read-only workspace folder.`, "error");
					return true;
				}
			}
			return false;
		};
		const stored = latestAssistOf(path).run;
		const carriesOn = (r: BuildRun | null): r is BuildRun => Boolean(r && planHashMatches(r.planHash, plan) && sameScope(r.scope, scope));
		if (carriesOn(stored) ? cannotWrite(stored.units, true) : cannotWrite(previewScopedUnits ?? units)) return;
		// Whether the model costs money is read from opencode's list of models, and on a fresh launch nothing has asked
		// for that list yet: it was empty here, the chosen model was not found in it, and a model not found counted as
		// local, so a build on a paid model began with no cost budget. opencode is started first, as the first turn
		// would have started it anyway.
		if (snapshot(agent).status.state !== "ready" || !snapshot(agent).models.length) await start();
		if (!active()) return;
		const opencode = snapshot(agent).status;
		if (opencode.state !== "ready") return notify(opencode.message || "opencode is not ready, so nothing can be built.", "error");
		const model = currentModelNow();
		// With no model chosen and no local one found, opencode refuses the turn: it never falls back on a paid model.
		const local = !model || modelIsLocal(snapshot(agent).models, model, snapshot(state).settings.agentOwnModels);
		const before = latestAssistOf(path).run;
		let cost: number | undefined;
		// Asked for a new run, and for one carried on that has no cost budget: it was begun on a local model, or
		// before the model was known to be one that may cost money.
		if (!local && !(carriesOn(before) && before.budget.cost !== undefined)) {
			const scopeNote = scope
				? ` (${scopedCount} scoped ${scopedCount === 1 ? "unit" : "units"} for ${scope.label?.trim() || (scope.kind === "node" ? scope.nodeId : scope.groupId)})`
				: "";
			const answer = await askUser(`${model} may cost money${scopeNote}. Stop the build at what cost?`, "1");
			if (!active() || answer === null) return;
			cost = Number(answer);
			if (!Number.isFinite(cost) || cost <= 0) return notify("Give the budget as a number above zero.");
		}
		// A run that stopped at its budget is carried on only when it is given more (`spentUp`), and that is asked
		// for here, each time, since it spends money: a cost is a number to give; more tokens, a yes or a no.
		const carried = carriesOn(before) ? before : null;
		const short = carried && spentUp(carried);
		let moreTokens = false;
		if (carried && short?.cost && cost === undefined) {
			const answer = await askUser(`The build has spent ${carried.cost.toFixed(2)}, and its budget was ${carried.budget.cost}. Stop it at what cost now?`, String(nextCostBudget(carried)));
			if (!active() || answer === null) return;
			const raised = readCostBudget(answer, carried.cost);
			if (raised === null) return notify(`Give the new budget as a number above the ${carried.cost.toFixed(2)} already spent.`);
			cost = raised;
		}
		if (carried && short?.tokens) {
			const CARRY_ON = "Carry on";
			const answer = await choose(`The build has used ${carried.tokens.toLocaleString()} tokens, and its budget was ${carried.budget.tokens.toLocaleString()}. Carry on for up to ${DEFAULT_TOKEN_BUDGET.toLocaleString()} more?`, [CARRY_ON]);
			if (!active() || answer !== CARRY_ON) return;
			moreTokens = true;
		}
		// Read after the question, not before it: what was changed in the run while the question was open is in it.
		const held = latestAssistOf(path).run;
		let run: BuildRun;
		if (carriesOn(held)) {
			run = plain(held);
			raiseBudget(run, { cost, tokens: moreTokens });
			requeueRunning(run);
			if (cannotWrite(run.units, true)) return;
		} else {
			run = newRun({ hash, model, prints: nodePrints(plan), ...(scope ? { scope } : {}) }, units, map, cost === undefined ? {} : { cost });
			classifyUnits(run, plan, driftFor((documents.get(canonical(path)) ?? documents.get(path))?.model.uri.toString()).moved);
			if (scope) {
				scopeRunUnits(run, plan, scope, priorNames);
			}
			// What is already built is built where it is now, which the plan's own record says: the same rule holds there.
			if (cannotWrite(run.units)) return;
		}
		building.set(path, run);
		ended = () => {
			if (building.get(path) === run) building.delete(path);
			if (runEpoch !== currentAssistEpoch() || untrack(workspaceResetEpoch) !== startResetEpoch) return;
			// However the build ended, nothing is being built now. A build that left without saying so (the folder was
			// changed under it, or something outside a unit threw) must not leave the run saying that it is.
			const stored = latestAssistOf(path).run;
			if (!stored || (stored.status !== "running" && !stored.units.some((u) => u.status === "running"))) return;
			requeueRunning(run);
			if (run.status === "running") run.status = "stopped";
			// The file is the other folder's to write when the folder has changed: only what is shown is put right.
			if (!publish(path, run, root, runEpoch, startWs, startResetEpoch) && runEpoch === currentAssistEpoch() && untrack(workspaceResetEpoch) === startResetEpoch) updateAssist(path, { run: plain(run) });
		};
		stopping.delete(path);
		run.status = "running";
		const rawSkills = await backend.agent("skills", []).catch(() => []);
		if (!active()) return;
		const skills = Array.isArray(rawSkills)
			? rawSkills.map((s) => (s as { id?: string } | null)?.id ?? "").filter(Boolean)
			: [];
		const hasProcSkill = skills.some((s) => s.toLowerCase() === "ssl-new-procedure");
		const unitSkills = hasProcSkill ? ["ssl-new-procedure"] : [];
		const unitSkillFallback = hasProcSkill ? "" : (fallbackSkillPrompt("ssl-new-procedure") ?? "");
		if (!hasProcSkill) {
			notify("Using built-in ssl-new-procedure guidance (install the SSL Starter Pack in Customizations to customize it).");
		}
		updateAssist(path, { progress: "Surveying the workspace…" });
		const spec = specText.split("\n## Units")[0]!.trim();
		const callable = await survey(plan, spec);
		if (!active()) return;
		const builtIns = await builtInsSaid(root);
		if (!active()) return;
		publish(path, run, root, runEpoch, startWs, startResetEpoch);
		for (;;) {
			if (!active()) return;
			if (stopping.has(path)) {
				run.status = "stopped";
				break;
			}
			const next = nextStep(run);
			if ("ends" in next) {
				run.status = next.ends;
				if (next.ends === "budget") notify("The build reached its budget and has stopped. Carrying on spends more.");
				break;
			}
			// The cost budget is asked for above, of the model chosen as the build begins, and only of one that may
			// cost money. Changed to such a model while the build ran, the build went on with no budget at all. It
			// stops before the next turn, and carrying on asks for the budget as a new build would have.
			if (noBudgetFor(run)) {
				run.status = "stopped";
				notify(`The build has stopped: the model is now ${modelNow()}, which may cost money, and this build has no cost budget. Carrying on asks for one.`);
				break;
			}
			const unit = next.unit;
			try {
				await buildUnit(path, root, runEpoch, startWs, startResetEpoch, plan, spec, run, unit, callable, unitSkills, unitSkillFallback, builtIns);
			} catch (e: any) {
				if (!active()) return;
				// A unit is marked as being built before its first turn. When building it threw (the language server
				// gone, a script that could not be read), it stayed marked for the rest of the session: nothing took
				// it up again, and the run ended "built" with the unit still shown as building. It is stuck, with the
				// reason, so it can be tried again. The build stops here: what threw once is likely to throw for the
				// next unit too, after another turn has been spent on it.
				unit.status = "stuck";
				unit.problems = [`It could not be built: ${e?.message ?? e}`];
				run.status = "stopped";
				notify(`The build stopped at ${unit.name}: ${e?.message ?? e}`, "error");
				break;
			}
		}
		if (!active()) return;
		// "Carry on building" is offered on a run that has finished too. With nothing left to build it built nothing,
		// and still asked for the second opinion it already had: a turn of the model, and its cost, for each click.
		// It is asked for what has passed since it was last asked, whichever call that passed in (`passedPrint`).
		if (run.status === "built" && run.reviewOf !== passedPrint(run.units, plan)) {
			updateAssist(path, { progress: "Asking for a second opinion…" });
			await secondOpinion(path, root, runEpoch, startWs, startResetEpoch, plan, spec, run);
		}
		if (!active()) return;
		publish(path, run, root, runEpoch, startWs, startResetEpoch);
		stopping.delete(path);
		if (run.status === "built" && run.units.every((u) => u.status === "kept")) {
			if (!run.scope) {
				const latest = planOf(path);
				if (latest && !savePlan(path, settleBuilt(latest, run))) {
					notify("Nothing in the code needed to change, but the plan could not be updated.", "error");
				} else {
					notify("Nothing in the code needed to change. The chart is recorded as built.");
				}
			} else {
				notify("Nothing in the scoped units needed to change.");
			}
		} else if (run.status === "built") {
			const stuck = run.units.filter((u) => u.status !== "passed" && u.status !== "kept").length;
			notify(stuck ? `The build is done, but ${stuck} ${stuck === 1 ? "unit is" : "units are"} stuck. Nothing has been written.` : "The build is ready to review. Nothing has been written.");
			if (run.scope && !stuck && scriptsToReview(run, plan).length > 0) {
				void reviewBuild(path);
			}
		}
	}).finally(() => ended());
}

export function stopBuild(path: string) {
	stopping.add(path);
	void interrupt();
}

const mutate = (path: string, change: (run: BuildRun) => void): BuildRun | null => {
	const live = building.get(path);
	if (live) {
		change(live);
		return publish(path, live) ? plain(live) : null;
	}
	const current = latestAssistOf(path).run;
	if (!current) return null;
	const run = plain(current);
	change(run);
	return publish(path, run) ? run : null;
};

/** Puts a stuck unit, and those waiting on it, back in the queue. */
export function retryUnit(path: string, name: string) {
	const root = snapshot(state).workspace?.root;
	const ro = readOnlyPlanMessage(path, "update build units", root ? runFile(path, root) : undefined);
	if (ro) return void notify(ro, "error");
	mutate(path, (run) => {
		for (const unit of run.units) {
			if (unit.name === name || unit.status === "skipped") {
				unit.status = "pending";
				delete unit.problems;
			}
		}
	});
}

/** The units the second opinion can be sent back to: named in it, and not in their script yet. */
export const reworkable = (run: BuildRun, plan: Plan) => namedByOpinion(run, (u) => isGiven(u, plan));

/** Sends what the second opinion names back to the agent, with the opinion and the code it is about, and builds on. */
export async function reworkByOpinion(path: string) {
	const root = snapshot(state).workspace?.root;
	const ro = readOnlyPlanMessage(path, "rework build units", root ? runFile(path, root) : undefined);
	if (ro) return void notify(ro, "error");
	const plan = planOf(path);
	if (!plan) return;
	const scope = latestAssistOf(path).run?.scope;
	let sent = false;
	const saved = mutate(path, (run) => {
		const units = reworkable(run, plan);
		sent = units.length > 0;
		sendBackWith(run, units);
		settleAccepted(run, plan);
	});
	if (saved && sent) await startBuild(path, scope);
}

export function answerUnit(path: string, name: string, answer: string) {
	const root = snapshot(state).workspace?.root;
	const ro = readOnlyPlanMessage(path, "answer build unit questions", root ? runFile(path, root) : undefined);
	if (ro) return void notify(ro, "error");
	mutate(path, (run) => {
		const unit = run.units.find((u) => u.name === name);
		if (!unit || !answer.trim()) return;
		unit.answer = answer.trim();
		unit.status = "pending";
		delete unit.problems;
		for (const other of run.units) {
			if (other.status === "skipped") {
				other.status = "pending";
				delete other.problems;
			}
		}
	});
}

export function discardRun(path: string) {
	const root = snapshot(state).workspace?.root;
	const ro = readOnlyPlanMessage(path, "discard this build", root ? runFile(path, root) : undefined);
	if (ro) {
		notify(ro, "error");
		return false;
	}
	return publish(path, null);
}

/**
 * The scripts with something to review: each that has a passed unit whose code it has not been given, accepted
 * before or not (`unitsToReview`). It used to be the scripts not accepted yet. A script accepted with one unit
 * passed and another stuck was then never offered again: the stuck unit, tried again and passed, never reached
 * the file, and the plan recorded it as built the next time it was opened.
 */
export const scriptsToReview = (run: BuildRun, plan: Plan): string[] => [...new Set(unitsToReview(run, plan).map((u) => scriptOf(u, plan)))];

/**
 * The links, in the plan's text: an undoable edit, saved when you save the plan.
 * Each step is recorded as the run was built from it (`BuildRun.prints`), which need not be how the chart has it now: a
 * review stays open for as long as you like, and the chart can be changed under it. Recorded as the chart then
 * stood, a step changed since the build counted as built, and was never built. Where nothing says what the run was
 * built from, the procedures are linked to their steps and no step is recorded as built.
 */
function recordAccepted(path: string, script: string, runOverride?: BuildRun | null, made: Edge[] = []) {
	const plan = planOf(path);
	const run = runOverride ?? latestAssistOf(path).run;
	if (!plan || !run) return;
	// Only what the script has been given: a unit of it that passed later, and waits for review, is not built yet.
	const accepted = run.units.filter((u) => u.status === "passed" && isGiven(u, plan) && scriptOf(u, plan) === script);
	const recorded = recordBuilt(plan, plain(accepted), plain(run.units), plain(run.prints), made);
	const finished = !run.scope && !scriptsToReview(run, plan).length && run.units.every((u) => u.status === "passed" || u.status === "kept");
	savePlan(path, finished ? settleBuilt(recorded, run) : recorded);
}

/** Stage 5: one review per script, walked in turn. Nothing is applied until you accept it. */
export async function reviewBuild(path: string) {
	const epoch = currentAssistEpoch();
	const startRoot = snapshot(state).workspace?.root;
	const startWs = workspaceKey();
	const startResetEpoch = untrack(workspaceResetEpoch);
	const active = () =>
		Boolean(
			startRoot &&
				epoch === currentAssistEpoch() &&
				snapshot(state).workspace?.root === startRoot &&
				workspaceKey() === startWs &&
				untrack(workspaceResetEpoch) === startResetEpoch,
		);
	// First, so that a script whose accepting was undone is among those reviewed (`recheckAccepted`).
	await recheckAccepted(path);
	if (!active()) return;
	const root = startRoot!;
	const current = latestAssistOf(path).run;
	const plan = planOf(path);
	if (!current || !plan) return;
	const run = plain(current);
	const script = scriptsToReview(run, plan)[0];
	if (!script) return notify("Nothing is waiting for review.");
	// Accepting writes the file, or rewrites it in the editor. A build begun before its scripts were checked, or
	// whose plan has had its target scripts changed since, can still name one it may not write.
	const why = scriptProblem(script);
	if (why) return notify(`The build cannot write ${script}: ${why}. Correct the plan's target scripts, or discard this build and write the plan doc again.`, "error");
	const existing = await readScript(script, root);
	if (!active()) return;
	// The units this script has not been given. What it was given at an earlier review is in it already.
	const passed = unitsToReview(run, plan).filter((u) => scriptOf(u, plan) === script);
	/** What this review is of: asked again at the moment of accepting, and of rejecting (`reviewStale`). */
	const shown = shownOf(script, passed);
	const spans = await spansIn(existing);
	if (!active()) return;
	const proposed = assembleScript(existing, bannerFor(plan), passed, plan, spans);
	const reviewTarget = resolvePlanScriptPath(root, script);
	if (!reviewTarget) return notify(`The build cannot write ${script}: path is outside the open workspace or targets reserved metadata.`, "error");
	/** What a text for this script calls, by the names that its calls have when the chart is compared with the code (`driftFor`). */
	const callsOf = (text: string) => withTimeout(Promise.all([session.scratchCalls(text, reviewTarget), spansIn(text)]).then(([edges, own]) => placedIn(root, edges).map((e) => {
		// Its own procedure by the whole name, `ExecFunction("Sample.Release.Of")`: the server looks for the file, which may not be there yet.
		const procedure = e.resolved ? undefined : own.find((each) => nameIn(script, each.name).toLowerCase() === e.target.toLowerCase())?.name;
		return procedure ? { ...e, resolved: true, to: { script, procedure } } : e;
	})).catch(() => null), 4000, null);
	const [reading, named] = await Promise.all([read(proposed), callsOf(proposed)]);
	if (!active()) return;
	const proposedCalls = named ?? reading.edges;
	const unresolved = reading.edges.filter((e) => !e.resolved).map((e) => e.target);
	const unbuilt = unbuiltNodes(plan, run);
	// A model opencode does not list was called a local one here (`?? true`). What is not known to be local is not
	// called local (`modelIsLocal`); a build with no model chosen ran on a local one, or not at all.
	const local = !run.model || modelIsLocal(snapshot(agent).models, run.model, snapshot(state).settings.agentOwnModels);
	const checks: Check[] = [
		{ label: "Every step of the chart is built", ok: !unbuilt.length, detail: unbuilt.length ? `nothing yet for ${unbuilt.map((t) => `"${t}"`).join(", ")}` : undefined },
		{ label: "Every call resolves", ok: !unresolved.length, detail: unresolved.length ? [...new Set(unresolved)].join(", ") : undefined },
		{ label: "No errors", ok: !reading.findings.some((f) => f.severity === 1), detail: foundSaid(reading.findings) },
		{ label: "This code has not been run", ok: null, detail: "SSL Studio cannot run SSL. Test it in STARLIMS." },
		...(local ? [{ label: "A draft from a local model", ok: null, detail: `${run.model ? `${run.model}: ` : ""}read it as you would a first attempt` }] : []),
	];
	const left = scriptsToReview(run, plan).length;
	openReview({
		title: `Build: ${script}${left > 1 ? ` (1 of ${left})` : ""}`,
		path: reviewTarget,
		original: existing ?? "",
		proposed,
		language: "ssl",
		checks,
		note: opinionNote(run, plan),
		noteTitle: "The second opinion on this build",
		acceptLabel: existing === null ? "Accept and create the file" : "Accept into the editor",
		onRefreshChecks: async (nextText) => {
			const refreshed = await analyzeStrictly(nextText, baseName(reviewTarget), existing ?? "").catch(() => null);
			return refreshSslProposalChecks(checks, refreshed, false);
		},
		onAccept: async (final) => {
			if (!active()) return;
			const full = resolvePlanScriptPath(root, script);
			if (!full) throw new Error(`${script} is outside the open workspace or targets reserved metadata.`);
			if (isPathReadOnly(full, snapshot(state).workspace) || isPathReadOnly(path, snapshot(state).workspace)) {
				throw new Error(readOnlyPlanMessage(path, `write ${script}`, full) ?? `${script} is in a read-only workspace folder.`);
			}
			// The plan records this, so it must be open; the script is what you see afterwards.
			if (!planOf(path)) await openFile(path, { duringReview: true });
			if (!active()) return;
			// Asked while nothing is written yet, of the text that was changed in the review. Until this function ends no
			// other file can be opened: with the script there already, the app seemed to stand still for as long as the server took.
			const calls = sameText(final, proposed) ? proposedCalls : ((await callsOf(final)) ?? proposedCalls);
			if (!active()) return;
			// One question, asked here and not when the review opened: is what the review shows still what accepting
			// would act on? The run it was opened from, the target script, and then the script's text. Where it is
			// not, nothing is written and nothing is recorded: the error leaves the review open and says why.
			const planNow = planOf(path);
			if (!planNow) throw new Error("the plan could not be opened, so nothing was written");
			const stale = reviewStale(shown, latestAssistOf(path).run, planNow);
			if (stale) throw new Error(stale);
			// The proposed text was put together from the script as it read when the review opened, and replaces all of
			// it: accepted over a script changed since, it took out whatever had been typed there meanwhile.
			const changed = () => new Error(`${script} has changed since this review was opened, so nothing was written. Reject this review and open it again: it then shows the build against the script as it is now`);
			const now = await readScript(script, root);
			if (!active()) return;
			if (!sameText(now, existing)) throw changed();
			/** What the script would read as again with this accepting taken back (`BuildUnit.was`). */
			let was: string[] = [];
			if (now === null) {
				// No script when the review opened, and none that reads now. One that is there is not written over.
				const exists = await fileExists(full);
				if (!active()) return;
				if (exists) throw new Error(`${script} is there, and could not be read, so nothing was written`);
				if (isPathReadOnly(full, snapshot(state).workspace)) {
					throw new Error(readOnlyPlanMessage(path, `create ${script}`, full) ?? `${script} is in a read-only workspace folder.`);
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
				// buffer. A script that could not be opened used to be reported as applied to, and recorded as
				// accepted, though nothing had been written.
				const doc = documents.get(canonical(full)) ?? documents.get(full);
				if (!doc || doc.model.isDisposed()) throw new Error(`${script} could not be opened, so nothing was written`);
				if (doc.binary) throw new Error(`${script} is open as a binary file, so nothing was written`);
				const before = doc.model.getValue();
				if (!sameText(before, existing)) throw changed();
				if (!applyText(monaco.Uri.file(full).fsPath, final)) throw new Error(`${script} could not be opened, so nothing was written`);
				// Undone, the buffer reads as before; closed without saving, the script reads as it was last saved.
				was = [...new Set([before, doc.savedText].map(textPrint))].filter((print) => print !== textPrint(final));
			}
			if (!active()) return;
			const after = mutate(path, (r) => giveTo(r, shown, planNow, was));
			recordAccepted(path, script, after, calls);
			notify(now === null ? `Created ${script}.` : `Applied to ${script}. Review and save it; undo reverts it.`);
			const latestPlan = planOf(path) ?? planNow;
			if (after && scriptsToReview(after, latestPlan).length) void reviewBuild(path);
		},
		onReject: async () => {
			if (!active()) return;
			// A review is of one run and one target: where the build has changed since, or the target has, there is
			// nothing of this review's to send back, and the new build's units are not sent back in its place.
			const sendsBack = () => {
				const runNow = latestAssistOf(path).run;
				return Boolean(runNow && stillShown(shown, runNow, planOf(path) ?? plan).length);
			};
			if (!sendsBack()) return;
			const roBefore = readOnlyPlanMessage(path, "reject and re-queue build units", runFile(path, root));
			if (roBefore) return void notify(roBefore, "error");
			const reason = await askUser(`What is wrong with ${script}? It goes back to the agent with your reason. Empty keeps it for later.`);
			if (!active() || !reason?.trim()) return;
			const roAfter = readOnlyPlanMessage(path, "reject and re-queue build units", runFile(path, root));
			if (roAfter) return void notify(roAfter, "error");
			const saved = mutate(path, (r) => {
				const planNow = planOf(path) ?? plan;
				const back = stillShown(shown, r, planNow);
				if (!back.length) return;
				for (const unit of back) {
					unit.status = "pending";
					unit.feedback = reason.trim();
					// It is asked to put this version right. Without it the agent wrote the procedure afresh, faults and all.
					if (unit.code) unit.draft = unit.code;
					delete unit.opinion;
					delete unit.code;
				}
				r.status = "stopped";
				delete r.review;
				delete r.reviewOf;
				settleAccepted(r, planNow);
			});
			if (!saved) notify("Could not save rejection feedback because the build state could not be updated.", "error");
		},
	});
}
