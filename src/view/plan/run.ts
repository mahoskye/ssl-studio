// Planning mode's stages 2 and 3 (docs/PLANNING-MODE.md): SSL Studio surveys the
// workspace, the agent asks and suggests, then writes a spec for review. The code
// is not touched here. As in the tidy steps, the agent has no file tools: what it
// needs arrives in the prompt, and what it returns is applied after you agree.
import { whyFailed } from "../../shared/modelTrouble";
import { fallbackSkillPrompt } from "../../shared/sslStarterPack";
import { createEffect, createMemo, createSignal, createStore, snapshot, untrack } from "solid-js";
import { createAsyncQuery } from "../asyncQuery";
import { backend, fileExists } from "../backend";
import { ask, agent, budgetNow, currentModelNow, inOneJob, interrupt, start } from "../agent/store";
import { choose } from "../dialogs";
import { openReview, type Check } from "../editor/Review";
import { monaco } from "../editor/monaco";
import { session } from "../lsp/session";
import { describeElement } from "../panels/Reference";
import { applyText, canonical, documents, folderForPath, historyChanged, isPathReadOnly, isPrimaryReadOnly, keepTab, notify, planDocVersion, readOnlyFolderForPath, save, setState, state, workspaceFolders, workspaceKey, workspaceResetEpoch } from "../state";
import { workPrompt } from "../projectDocs";
import { docs } from "../project";
import { isInside, relativeTo, resolvePath } from "../../shared/paths";
import { room } from "../../shared/contextBudget";
import { cut, workFor } from "../../shared/workContext";
import { callFrom, runDataSource, scriptCallName } from "../../shared/callPath";
import { isDataSourceName } from "../../shared/lexicalTokens";
import { describedTables } from "../../shared/schemaIndex";
import { addQuestions, answerQuestion, applySuggestion, formatSurvey, MAX_SURVEY_CHARS, isAllowedContextPath, looksCut, nounsOf, openQuestions, overLimit, parseContext, parseQuestions, parseSpec, parseSuggestions, planHash, planHashMatches, planTargetsOf, printSpec, readBlocks, refinePrompt, specHash, askedOf, assumedIn, withoutAssumed, inPlannedScripts, printAssumed, stillToRead, withAnswers, specPrompt, unaccounted, type ContextRequest, type Suggestion, type Survey } from "./assist";
import { modelIsLocal, procedureSpans, procedureText, sameText, type BuildRun, type ProcedureSpan } from "./build";
import { builtOf, revisionText, settledNodes } from "./built";
import { resolvePlanScriptPath, workspaceResetTick } from "./drift";
import { arrangedOn } from "./chart";
import { codeOf, parsePlan, printPlan, type Plan } from "./model";

export { isAllowedContextPath };

const ASSIST_TOOL_LIMIT = 2;

export type AssistState = { running: "" | "refine" | "spec" | "build" | "tests"; progress: string; warnings: string[]; suggestions: Suggestion[]; tokens: number; cost: number; specVersion: number; run: BuildRun | null };
const blank = (): AssistState => ({ running: "", progress: "", warnings: [], suggestions: [], tokens: 0, cost: 0, specVersion: 0, run: null });

const [assists, setAssists] = createStore<Record<string, AssistState>>({});
const newIds = new Map<string, Map<string, string>>();
let assistEpoch = 0;

/** Monotonic epoch incremented on workspace reset so unwinding old runs cannot mutate or toast in a new/reopened workspace. */
export const currentAssistEpoch = () => assistEpoch;

export const assistOf = (path: string): AssistState => assists[path] ?? blank();
export const latestAssistOf = (path: string): AssistState => snapshot(assists)[path] ?? blank();
const update = (path: string, patch: Partial<AssistState>) => {
	setAssists((s) => {
		const cur = (s[path] ??= blank());
		Object.assign(cur, patch);
	});
};
export const updateAssist = update;

/** Clears all per-plan assistant state (suggestions, running runs, warnings, tokens) on workspace switch. */
export function resetAssists() {
	assistEpoch++;
	const active = snapshot(assists);
	let hadRunning = false;
	for (const [p, st] of Object.entries(active)) {
		if (st?.running) {
			hadRunning = true;
			stopped.add(p);
		}
	}
	inFlight.clear();
	newIds.clear();
	setAssists((s) => {
		for (const k of Object.keys(s)) delete s[k];
	});
	if (hadRunning) void interrupt();
}

/** Reads a companion `.plan.md` from its open editor buffer when open (honoring unsaved edits), or from disk otherwise. */
export async function readPlanDoc(file: string): Promise<string | null> {
	const open = documents.get(canonical(file));
	if (open && !open.model.isDisposed()) return open.binary ? null : open.model.getValue();
	return backend.read(file).then(
		(f) => (f.binary ? null : f.text),
		() => null,
	);
}

/**
 * Returns a workspace-scoped display/context path for any Primary or Secondary
 * workspace file when allowed (non-hidden, non-`.git`, non-`.ssl-studio`), or null.
 */
function allowedWorkspaceContextRel(fullPath: string, ws = snapshot(state).workspace): string | null {
	if (!ws || !fullPath) return null;
	const folders = workspaceFolders(ws);
	const owner = folderForPath(fullPath, ws) ?? folders.find((f) => isInside(f.path, fullPath));
	if (!owner) return null;
	const relInOwner = relativeTo(owner.path, fullPath).replace(/\\/g, "/");
	if (!isAllowedContextPath(relInOwner)) return null;
	if (canonical(owner.path) === canonical(ws.root)) return relInOwner;
	return `${owner.name}/${relInOwner}`;
}

/** Resolves a `CONTEXT FILE` request against Primary or `<SecondaryFolderName>/<rel>`, rejecting hidden/outside paths. */
function resolveWorkspaceContextFile(requested: string, ws = snapshot(state).workspace): string | null {
	if (!ws || !requested) return null;
	const trimmed = requested.trim().replace(/\\/g, "/");
	if (!isAllowedContextPath(trimmed)) return null;
	const slash = trimmed.indexOf("/");
	if (slash > 0) {
		const prefix = trimmed.slice(0, slash);
		const rest = trimmed.slice(slash + 1);
		const secondary = workspaceFolders(ws).find(
			(f) => !f.primary && f.name.toLowerCase() === prefix.toLowerCase(),
		);
		if (secondary && rest && isAllowedContextPath(rest)) {
			const full = resolvePath(secondary.path, rest);
			if (isInside(secondary.path, full)) return full;
		}
	}
	const full = resolvePath(ws.root, trimmed);
	return isInside(ws.root, full) ? full : null;
}

/**
 * Builds lean, non-duplicative context options (ticket, step/target `.ssl` scripts,
 * and `.plan.json`/`.plan.md` when no workspace ticket already embeds them) for Plan→Agent handoffs.
 * Returns `null` if the active workspace changes or resets while checking files on disk.
 */
export async function planAgentHandoffOptions(
	planPath: string,
	plan: Plan,
	focusScripts?: readonly string[],
): Promise<{ cleanContext: true; ticket?: string; attachFiles: string[]; withGoverningDocs: boolean } | null> {
	const ws = snapshot(state).workspace;
	const root = ws?.root ?? "";
	const startWs = workspaceKey();
	const startEpoch = untrack(workspaceResetEpoch);
	const stillHere = () =>
		(snapshot(state).workspace?.root ?? "") === root &&
		workspaceKey() === startWs &&
		untrack(workspaceResetEpoch) === startEpoch;
	const folders = workspaceFolders(ws);
	const folderPaths = folders.map((f) => f.path);
	const planOwner = (ws ? folderForPath(planPath, ws) : null) ?? folders.find((f) => isInside(f.path, planPath));
	const planRoot = planOwner?.path ?? root;
	const attachFiles: string[] = [];
	const seen = new Set<string>();
	const addIfExists = async (candidate: string): Promise<boolean> => {
		const curWs = snapshot(state).workspace;
		if (!root || !candidate || !allowedWorkspaceContextRel(candidate, curWs)) return false;
		const key = canonical(candidate);
		if (seen.has(key)) return false;
		if (documents.get(key) || (await fileExists(candidate))) {
			if (!stillHere()) return false;
			seen.add(key);
			attachFiles.push(candidate);
			return true;
		}
		return false;
	};
	const rawTicket = typeof plan.ticket === "string" && plan.ticket.trim() ? plan.ticket.trim() : undefined;
	const allDocs = untrack(docs);
	const indexedTicketDoc = rawTicket
		? allDocs.find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === rawTicket.toLowerCase())
		: undefined;
	const ticket = indexedTicketDoc?.ticket;
	// Only omit .plan.json / .plan.md when the indexed ticket's work context actually embeds them (workText caps plans at 6).
	const includedPlanKeys = new Set(
		ticket ? (workFor(allDocs, ticket)?.plans ?? []).slice(0, 6).map((p) => canonical(p.path)) : [],
	);
	const specFile = specPath(planPath);
	if (!ticket || !includedPlanKeys.has(canonical(planPath))) {
		await addIfExists(planPath);
		if (!stillHere()) return null;
	}
	if (!ticket || !includedPlanKeys.has(canonical(specFile))) {
		await addIfExists(specFile);
		if (!stillHere()) return null;
	}
	const explicitFocus = (focusScripts ?? []).map((s) => s.trim()).filter(Boolean);
	const fallbackScripts = [
		...planTargetsOf(plan),
		...(builtOf(plan)?.units.map((u) => u.script) ?? []),
	]
		.map((s) => s.trim())
		.filter(Boolean);
	const scriptCap = ticket ? 2 : 3;
	let attachedScripts = 0;
	const attachCandidates = async (list: readonly string[]): Promise<boolean> => {
		for (const script of list) {
			if (attachedScripts >= scriptCap) break;
			const resolved =
				(planRoot ? resolvePlanScriptPath(planRoot, script, folderPaths) : null) ??
				(root && planRoot !== root ? resolvePlanScriptPath(root, script, folderPaths) : null);
			if (resolved && (await addIfExists(resolved))) {
				attachedScripts++;
			} else if (root && planRoot !== root) {
				const fallback = resolvePlanScriptPath(root, script, folderPaths);
				if (fallback && fallback !== resolved && (await addIfExists(fallback))) attachedScripts++;
			}
			if (!stillHere()) return false;
		}
		return true;
	};
	// Attach focused scripts when specified; fall back to plan targets/built scripts only if none of the focused scripts exist on disk.
	if (explicitFocus.length) {
		if (!(await attachCandidates(explicitFocus))) return null;
	}
	if (attachedScripts === 0) {
		if (!(await attachCandidates(fallbackScripts))) return null;
	}
	if (!stillHere()) return null;
	return {
		cleanContext: true,
		...(ticket ? { ticket } : {}),
		attachFiles,
		withGoverningDocs: !ticket,
	};
}

/** The companion plan doc (`<Name>.plan.md`) beside a plan's flowchart (`<Name>.plan.json`, ADR 0033). */
export const planDocPath = (planPath: string) => planPath.replace(/\.plan\.json$/i, ".plan.md");
export const specPath = planDocPath;

/** Returns a read-only refusal message if `path`, `targetPath`, or Primary root is locked (ADR 0056); null when writable. */
export function readOnlyPlanMessage(path: string, action: string, targetPath?: string): string | null {
	const ws = snapshot(state).workspace;
	const locked = isPathReadOnly(path, ws)
		? path
		: targetPath && isPathReadOnly(targetPath, ws)
			? targetPath
			: isPrimaryReadOnly(ws)
				? (ws?.root ?? null)
				: null;
	if (!locked) return null;
	const folder = readOnlyFolderForPath(locked, ws) ?? folderForPath(locked, ws);
	return `“${folder?.name ?? "This folder"}” is marked read-only. Unlock the folder to ${action}.`;
}

/**
 * Per-run paid-model confirmation guard (`AGENTS.md`, `Q3`, `C3-2`).
 * Re-checked upfront and before every automated LLM turn so switching from local/unset
 * to a paid model (or switching between paid models) mid-run never spends money without
 * explicit `choose()` approval.
 */
export function createPaidTurnGuard(action: string, maxTurns: number, active: () => boolean) {
	const confirmed = new Set<string>();
	return async (remainingTurns = maxTurns): Promise<boolean> => {
		while (true) {
			if (!active()) return false;
			const model = currentModelNow();
			if (!model) return true;
			const key = model.trim().toLowerCase();
			if (confirmed.has(key)) return true;
			if (snapshot(agent).status.state !== "ready" || !snapshot(agent).models.length) {
				await start();
				if (!active()) return false;
			}
			if (snapshot(agent).status.state !== "ready") {
				notify("The agent is not running yet. Start opencode to run this action.", "error");
				return false;
			}
			const latest = currentModelNow();
			if (!latest) return true;
			const latestKey = latest.trim().toLowerCase();
			if (confirmed.has(latestKey)) return true;
			if (modelIsLocal(snapshot(agent).models, latest, snapshot(state).settings.agentOwnModels)) return true;
			const RUN = `Run ${action}`;
			const turnsText = remainingTurns === 1 ? "1 turn" : `up to ${remainingTurns} turns`;
			const ans = await choose(
				`${latest} is not a local model and may cost money. Run ${action} (${turnsText})?`,
				[RUN],
			);
			if (!active() || ans !== RUN) return false;
			confirmed.add(latestKey);
		}
	};
}

/** Confirms multi-turn automation on a non-local paid model via `choose()` before spending tokens (AGENTS.md, Q3). */
export function confirmPaidAutomation(action: string, maxTurns: number, active: () => boolean): Promise<boolean> {
	return createPaidTurnGuard(action, maxTurns, active)(maxTurns);
}

export const planOf = (path: string): Plan | undefined => {
	const doc = documents.get(canonical(path)) ?? documents.get(path);
	return doc && !doc.binary && !doc.model.isDisposed() ? parsePlan(doc.model.getValue()).plan : undefined;
};
/** The text a plan is to have, with what has not changed left as it stands in the open document. */
export const planText = (path: string, plan: Plan) => {
	const doc = documents.get(canonical(path)) ?? documents.get(path);
	const was = doc && !doc.binary && !doc.model.isDisposed() ? doc.model.getValue() : undefined;
	return printPlan(was === undefined ? plan : arrangedOn(parsePlan(was).plan, plan), was);
};
export const savePlan = (path: string, plan: Plan) => applyText(path, planText(path, plan));
const rel = (path: string, root = snapshot(state).workspace?.root) => relativeTo(root, path);
const METHOD = 6;
const PROCEDURES = new Set([METHOD, 12]); // LSP SymbolKind: Method, Function.
const fileOf = (uri: string) => monaco.Uri.parse(uri).fsPath;

/**
 * The survey as the agent is given it, with the words whose text search ran out of time before it had read every
 * file and found nothing by then. The agent is told to check the chart against what already exists, "so nothing
 * is built twice": a word left out of the survey reads to it as a word that is nowhere, and with every search cut
 * short the survey said "Nothing in the workspace matched." of a workspace that had not been read. `nothing` is
 * whether the survey found nothing at all.
 */
export function surveySaid(text: string, nothing: boolean, unsearched: readonly string[]): string {
	if (!unsearched.length) return text;
	const note = `NOT SEARCHED TO THE END (the search ran out of time before it had read every file, so these words may be in the workspace though none is listed): ${unsearched.join(", ")}`;
	return nothing ? note : `${text}\n${note}`;
}

/** The folder of the project the category folders are in, as `scriptCallName` wants it. */
const codeFolderNow = () => snapshot(state).project?.code ?? "";

/**
 * A procedure whole, its doc comment with it. The server's answer to a symbol search holds only where the name
 * stands: read by it, a procedure the agent asked for came as the one line that names it, and the agent was not
 * told what it takes or returns.
 */
async function procedureIn(uri: string, name: string): Promise<string | null> {
	const text = await readPlanDoc(fileOf(uri));
	if (text === null) return null;
	const spans = procedureSpans(await session.scratchTree(text).catch(() => []));
	return procedureText(text, spans, name);
}

/** How another script calls a whole script. A class is made an object of. "" where the server does not say which it is. */
async function scriptCall(file: string, code: string): Promise<string> {
	const name = scriptCallName(file, codeFolderNow());
	return session.classStatement(code).then(
		(isClass) => (isClass ? `CreateUdObject("${name}", {...})` : `ExecFunction("${name}", {...})`),
		() => "",
	);
}

/** A whole script or data source called by its own name: `DueDates.SaveDueDates`, `DueDates.Holidays`. */
async function fileCalled(ref: string): Promise<{ file: string; call: string; code: string } | null> {
	const ws = snapshot(state).workspace;
	const wanted = `.${ref.trim().toLowerCase()}`;
	for (const path of (await backend.files().catch(() => null)) ?? []) {
		if (!/\.(ssl|srvscr|ds)(\.txt)?$/i.test(path)) continue;
		const file = allowedWorkspaceContextRel(path, ws);
		if (!file || !`.${scriptCallName(file, codeFolderNow())}`.toLowerCase().endsWith(wanted)) continue;
		const code = await readPlanDoc(path);
		if (code === null) return null;
		return { file, call: isDataSourceName(file) ? runDataSource(file, codeFolderNow()) : await scriptCall(file, code), code: code.trim() };
	}
	return null;
}

/**
 * A procedure found by name in a file the agent may be told of, with how another script calls it, or "" where that is not
 * known. `at` is left out for a whole script. One of the same name in another script will do where the agent asks, and not for `exact`: a chart may
 * name what is still to be written.
 */
export async function procedureCalled(ref: string, exact = false): Promise<{ file: string; call: string; code: string; at?: { uri: string; name: string } } | null> {
	const parts = ref.trim().split(".").filter(Boolean);
	const name = parts.at(-1)?.toLowerCase();
	if (!name) return null;
	const ws = snapshot(state).workspace;
	const found = (await session.workspaceSymbols(parts.at(-1)!).catch(() => []))
		.filter((s) => PROCEDURES.has(s.kind) && s.name.toLowerCase() === name)
		.map((s) => ({ symbol: s, file: allowedWorkspaceContextRel(fileOf(s.location.uri), ws) }))
		.filter((s): s is { symbol: (typeof s)["symbol"]; file: string } => Boolean(s.file));
	// Two scripts may each have one of that name: the one the name says, where it says a script.
	const script = parts.slice(0, -1).join(".").toLowerCase();
	const says = (file: string) => `.${scriptCallName(file, codeFolderNow()).toLowerCase()}`.endsWith(`.${script}`);
	const named = script ? found.find((f) => says(f.file)) : found[0];
	// A script may be called as a procedure of another one is.
	const whole = named ? null : await fileCalled(ref);
	const hit = named ?? found[0];
	if (whole || !hit || (exact && !named)) return whole;
	const code = await procedureIn(hit.symbol.location.uri, hit.symbol.name);
	return code === null ? null : { file: hit.file, call: callFrom(hit.file, hit.symbol.name, hit.symbol.kind === METHOD ? "method" : "procedure", codeFolderNow()), code, at: { uri: hit.symbol.location.uri, name: hit.symbol.name } };
}

const MAX_SOURCE_CHARS = 1500;

/**
 * Survey before you build: the agent cannot look, so SSL Studio does. `also` is text beside the chart that may name
 * tables and data sources: the ticket, the plan doc.
 */
export async function survey(plan: Plan, also = ""): Promise<string> {
	const ws = snapshot(state).workspace;
	const root = ws?.root;
	const startWs = workspaceKey();
	const startEpoch = untrack(workspaceResetEpoch);
	const stillHere = () =>
		snapshot(state).workspace?.root === root &&
		workspaceKey() === startWs &&
		untrack(workspaceResetEpoch) === startEpoch;
	if (!root || !ws) return "Nothing in the workspace matched.";
	const folderPaths = workspaceFolders(ws).map((f) => f.path);
	const found: Survey = { calls: [], targets: [], symbols: [], hits: [], callGraph: [] };
	/** The words whose text search was cut short with nothing found (`surveySaid`). */
	const unsearched: string[] = [];
	for (const word of nounsOf(plan)) {
		if (!stillHere()) return "";
		const symbols = await session.workspaceSymbols(word).catch(() => []);
		if (!stillHere()) return "";
		const curWs = snapshot(state).workspace;
		for (const s of symbols) {
			const fRel = allowedWorkspaceContextRel(fileOf(s.location.uri), curWs);
			if (!fRel) continue;
			if (PROCEDURES.has(s.kind) && !found.symbols.some((f) => f.name === s.name)) found.symbols.push({ name: s.name, file: fRel, call: callFrom(fRel, s.name, s.kind === METHOD ? "method" : "procedure", codeFolderNow()) });
		}
		// Asked for with whether the scan read every file. One word at a time, as before: the backend is one thread.
		// A search that fails or gives no answer is, as before, one that found nothing.
		const scan = await backend.searchScan(word, { caseSensitive: false }).catch(() => null);
		if (!stillHere()) return "";
		const scanWs = snapshot(state).workspace;
		const scanHits = scan?.hits ?? [];
		const shown = scanHits
			.filter((x) => !/\.(plan\.json|plan\.md|tidy\.md)$/i.test(x.path))
			.map((x) => ({ hit: x, file: allowedWorkspaceContextRel(x.path, scanWs) }))
			.filter((x): x is { hit: (typeof scanHits)[number]; file: string } => Boolean(x.file));
		// One line may hold several of the chart's words: it is told once, and the next line takes its place.
		for (const { hit: h, file } of shown.filter((x) => !found.hits.some((f) => f.file === x.file && f.line === x.hit.line)).slice(0, 3)) {
			found.hits.push({ word, file, line: h.line, text: h.text.trim().slice(0, 120) });
		}
		if (scan?.timedOut && !shown.length) unsearched.push(word);
	}
	found.symbols = found.symbols.slice(0, 30);
	found.hits = found.hits.slice(0, 20);
	// A larger model is given the code as well: from a name alone it cannot say whether the procedure does what is needed,
	// and asks the user, or plans it a second time. The others of the same script come after them: the matched ones call
	// them, and their names need not hold any of the chart's words.
	if (budgetNow().scale > 1) {
		let left = room(MAX_MATCHED_CHARS, budgetNow());
		const matched = found.symbols.slice(0, 12);
		const scripts = new Map<string, { text: string; spans: ProcedureSpan[] } | null>();
		for (const file of new Set(matched.map((s) => s.file))) {
			if (!stillHere()) return "";
			const full = resolveWorkspaceContextFile(file, snapshot(state).workspace);
			const text = full ? await readPlanDoc(full) : null;
			scripts.set(file, text === null ? null : { text, spans: procedureSpans(await session.scratchTree(text).catch(() => [])) });
		}
		const give = (s: Survey["symbols"][number]) => {
			const script = scripts.get(s.file);
			const code = script ? procedureText(script.text, script.spans, s.name) : null;
			if (!code || code.length > left) return;
			left -= code.length;
			s.code = code;
		};
		matched.forEach(give);
		for (const [file, script] of scripts) {
			const kind = matched.some((s) => s.file === file && s.call?.startsWith("CreateUdObject")) ? "method" : "procedure";
			for (const span of script?.spans ?? []) {
				if (found.symbols.some((s) => s.file === file && s.name.toLowerCase() === span.name.toLowerCase())) continue;
				const other: Survey["symbols"][number] = { name: span.name, file, call: callFrom(file, span.name, kind, codeFolderNow()) };
				give(other);
				if (other.code) found.symbols.push(other);
			}
		}
	}
	for (const ref of new Set(plan.nodes.map(codeOf).filter(Boolean))) {
		if (!stillHere()) return "";
		const called = await procedureCalled(ref, true);
		if (!stillHere()) return "";
		// A data source has its place below, with the others the chart names.
		if (!called || isDataSourceName(called.file)) continue;
		found.calls.push({ ref, call: called.call, code: called.code });
		if (called.at && session.supports("ssl/callGraph")) {
			const graph: any = await session.request("ssl/callGraph", { textDocument: { uri: called.at.uri }, procedure: called.at.name, depth: 1 }).catch(() => null);
			if (!stillHere()) return "";
			const names = new Map<string, string>((graph?.nodes ?? []).map((n: any) => [n.id, n.name]));
			for (const e of graph?.edges ?? []) found.callGraph.push(`${names.get(e.from) ?? e.from} calls ${e.target}${e.resolved ? "" : " (unresolved)"}`);
		}
	}
	found.callGraph = [...new Set(found.callGraph)].slice(0, 20);
	for (const target of planTargetsOf(plan)) {
		if (!stillHere()) return "";
		const targetFull = resolvePlanScriptPath(root, target, folderPaths);
		const targetRel = targetFull ? allowedWorkspaceContextRel(targetFull, snapshot(state).workspace) : null;
		if (!targetFull || !targetRel) continue;
		const text = await backend.read(targetFull).then(
			(f) => f.text,
			() => null,
		);
		if (!stillHere()) return "";
		if (text === null) {
			found.targets.push({ path: targetRel, outline: null });
			continue;
		}
		// Read as scratch text: looking must not put its findings in Problems.
		const lines: string[] = [];
		const walk = (list: monaco.languages.DocumentSymbol[], depth: number) => list.forEach((s) => (lines.push(`${"  ".repeat(depth)}${s.name}`), walk(s.children ?? [], depth + 1)));
		walk((await session.analyze(text).catch(() => ({ symbols: [] }))).symbols, 1);
		if (!stillHere()) return "";
		found.targets.push({ path: targetRel, outline: lines.join("\n") });
	}
	// Data sources: the ones the chart, the ticket or the plan doc names, or the words above were found in.
	const said = [plan.title, typeof plan.goal === "string" ? plan.goal : "", ...plan.nodes.flatMap((n) => [n.text, n.ref ?? "", n.notes ?? ""]), also].join("\n");
	const saidLow = said.toLowerCase();
	const sources: NonNullable<Survey["sources"]> = [];
	const inHits = new Set(found.hits.map((h) => h.file));
	for (const file of ((await backend.files().catch(() => null)) ?? []).filter(isDataSourceName)) {
		if (!stillHere()) return "";
		const fRel = allowedWorkspaceContextRel(file, snapshot(state).workspace);
		if (!fRel || sources.length >= 8) continue;
		if (!inHits.has(fRel) && !saidLow.includes(scriptCallName(fRel, codeFolderNow()).toLowerCase())) continue;
		const text = await readPlanDoc(file);
		if (text) sources.push({ file: fRel, call: runDataSource(fRel, codeFolderNow()), text: cut(text.trim(), room(MAX_SOURCE_CHARS, budgetNow())) });
	}
	if (sources.length) found.sources = sources;
	Object.assign(found, await describedTables(said, untrack(docs), budgetNow(), readPlanDoc));
	// The code of the linked steps has what all this leaves of the survey, and is cut only where that is too little: what is
	// cut off is where a procedure returns. The shortest is given first, and what it leaves goes to the others.
	const rest = formatSurvey({ ...found, calls: found.calls.map((c) => ({ ...c, code: "" })) }, budgetNow()).length;
	let share = Math.max(room(MAX_SURVEY_CHARS, budgetNow()) - rest, room(MAX_LINKED_CHARS, budgetNow()));
	[...found.calls]
		.sort((a, b) => a.code.length - b.code.length)
		.forEach((c, i, all) => {
			const most = Math.floor(share / (all.length - i));
			if (c.code.length > most) c.code = cut(c.code, most - CUT_NOTE);
			share -= c.code.length;
		});
	const nothing = !found.calls.length && !found.targets.length && !found.symbols.length && !found.hits.length && !found.callGraph.length && !sources.length && !found.tables?.length && !found.otherTables?.length;
	if (!stillHere()) return "";
	return surveySaid(formatSurvey(found, budgetNow()), nothing, unsearched);
}

const MAX_CONTEXT_CHARS = 8000;
/** The least that the code of all linked steps has together, however much else there is to say. */
const MAX_LINKED_CHARS = 1800;
/** What `cut` puts behind a text. */
const CUT_NOTE = " … (cut short)".length;
const MAX_MATCHED_CHARS = 1800;

/** Answers an agent's `CONTEXT` block from the workspace and the server. */
export async function readContext(requests: ContextRequest[]): Promise<string> {
	const root = snapshot(state).workspace?.root;
	const startWs = workspaceKey();
	const startEpoch = untrack(workspaceResetEpoch);
	const stillHere = () =>
		snapshot(state).workspace?.root === root &&
		workspaceKey() === startWs &&
		untrack(workspaceResetEpoch) === startEpoch;
	if (!root) return "";
	const parts = ["CONTEXT YOU ASKED FOR:"];
	for (const r of requests) {
		if (!stillHere()) return "";
		if (r.file) {
			const full = resolveWorkspaceContextFile(r.file, snapshot(state).workspace);
			if (!full) {
				parts.push(`FILE ${r.file}:`, "(blocked: hidden or outside-workspace paths cannot be read automatically)");
			} else {
				const text = await backend.read(full).then(
					(f) => f.text,
					() => null,
				);
				if (!stillHere()) return "";
				parts.push(`FILE ${r.file}:`, text === null ? "(no such file in the workspace)" : cut(text, room(MAX_CONTEXT_CHARS, budgetNow())));
			}
		}
		if (r.procedure) {
			const called = await procedureCalled(r.procedure);
			if (!stillHere()) return "";
			parts.push(`PROCEDURE ${r.procedure}${called ? `, in ${called.file}${called.call && `, called from another script as ${called.call}`}` : ""}:`, called ? cut(called.code, room(MAX_CONTEXT_CHARS, budgetNow())) : "(no such procedure in the workspace)");
		}
		if (r.element) {
			const text = await describeElement(r.element, root).catch(() => "");
			if (!stillHere()) return "";
			parts.push(`ELEMENT ${r.element}:`, text || "(the language server does not know it)");
		}
	}
	return parts.join("\n");
}

/** The planning skill, when the style guide has provided it. */
async function planningSkills(isActive: () => boolean): Promise<string[]> {
	if (snapshot(agent).status.state !== "ready") await start();
	if (!isActive() || snapshot(agent).status.state !== "ready") return [];
	const skills = ((await backend.agent("skills", []).catch(() => [])) as { id: string }[]).map((s) => s.id);
	if (!isActive()) return [];
	return skills.includes("ssl-plan") ? ["ssl-plan"] : [];
}
/** The planning skill's text, for a machine where opencode does not have it: the starter pack's own copy. */
const planningGuide = (skills: string[]) => (skills.length ? undefined : fallbackSkillPrompt("ssl-plan"));

export function warn(path: string, text: string) {
	setAssists((s) => {
		const cur = (s[path] ??= blank());
		if (!cur.warnings.includes(text)) cur.warnings.push(text);
	});
}

const CUT = "This prompt looks cut off: the model reported fewer tokens than it was sent, so it may have missed part of it. With Ollama, set a larger context (docs/INSTALL.md).";

/** Plans whose refine, spec or test script was told to stop. A build has its own, in `buildRun.ts`. */
const stopped = new Set<string>();
const inFlight = new Set<string>();
class Stopped extends Error {}

/**
 * Stops a refine, a spec or a test script. The turn in flight is interrupted,
 * whether or not it has begun to answer (the agent store follows a turn from
 * the moment it is asked), and its reply is dropped. Nothing more is asked, and
 * what the turn cost stays in the totals.
 */
export function stopAssist(path: string) {
	const running = latestAssistOf(path).running;
	if (!running || running === "build") return;
	stopped.add(path);
	update(path, { progress: "Stopping…" });
	void interrupt();
}

export async function askAgent(path: string, stage: string, text: string, skills: string[], toolLimit?: number, variant?: string): Promise<string | null> {
	const epoch = assistEpoch;
	if (stopped.has(path)) throw new Stopped();
	update(path, { progress: `${stage}: waiting for ${currentModelNow() || "the agent"}…` });
	const reply = await ask(text, { title: `${stage}: ${rel(path)}`, skills, show: `${stage}: ${rel(path)}`, toolLimit, variant, channel: "automation" });
	if (epoch !== assistEpoch) throw new Stopped();
	if (!reply) {
		if (stopped.has(path)) throw new Stopped();
		return null;
	}
	const input = reply.tokens?.input ?? 0;
	const addedTokens = input + (reply.tokens?.output ?? 0);
	const addedCost = reply.cost ?? 0;
	setAssists((s) => {
		const cur = (s[path] ??= blank());
		cur.tokens += addedTokens;
		cur.cost += addedCost;
	});
	if (stopped.has(path)) throw new Stopped();
	if (reply.outcome !== "succeeded") {
		notify(`The agent did not finish: ${reply.error ? whyFailed(reply.error) : reply.outcome}`, "error");
		return null;
	}
	if (looksCut(text.length, input + (reply.tokens?.cached ?? 0))) warn(path, CUT);
	return reply.text;
}

export const begin = (path: string, running: AssistState["running"], work: () => Promise<void>) => {
	if (inFlight.has(path) || latestAssistOf(path).running) return Promise.resolve();
	const root = snapshot(state).workspace?.root;
	const startWs = workspaceKey();
	const startResetEpoch = untrack(workspaceResetEpoch);
	if (!root) return Promise.resolve(notify("Open a folder first."));
	const epoch = assistEpoch;
	inFlight.add(path);
	stopped.delete(path);
	// What the run finds is written into this document: its tab is not one to give up to the next file clicked.
	keepTab(path);
	update(path, { running, warnings: [], progress: "" });
	let task: Promise<void>;
	try {
		task = inOneJob(work);
	} catch (e) {
		task = Promise.reject(e);
	}
	return task
		.catch((e: any) => {
			if (epoch !== assistEpoch || snapshot(state).workspace?.root !== root || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startResetEpoch) return;
			if (e instanceof Stopped) notify("Stopped. Nothing was changed.");
			else notify(`${e?.message ?? e}`, "error");
		})
		.finally(() => {
			if (epoch !== assistEpoch) return;
			inFlight.delete(path);
			stopped.delete(path);
			update(path, { running: "", progress: "" });
		});
};

/** The ticket a plan is for, with its behavior specs and decisions, leaving out plans so this chart/plan doc is not duplicated. */
async function workOf(path: string, plan: Plan, isActive: () => boolean): Promise<string | undefined> {
	const ticket = typeof plan.ticket === "string" ? plan.ticket.trim() : "";
	if (!ticket) return undefined;
	const work = await workPrompt(ticket, { plans: false, budget: budgetNow() });
	if (!isActive()) return undefined;
	if (!work) warn(path, `This plan is for ${ticket}, which is not among the project's tickets, so the agent is not told what the ticket asks.`);
	return work?.text;
}
const together = (...parts: (string | undefined | null)[]) => parts.filter(Boolean).join("\n\n") || undefined;

/** Stage 2: the agent finds what the chart leaves undecided. */
export function refine(path: string) {
	const ro = readOnlyPlanMessage(path, "refine this plan");
	if (ro) return Promise.resolve(notify(ro, "error"));
	return begin(path, "refine", async () => {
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
		const ensurePaid = createPaidTurnGuard("Refine", 4, active);
		if (!(await ensurePaid(4))) return;
		update(path, { progress: "Surveying the workspace…" });
		const work = await workOf(path, plan, active);
		if (!active()) return;
		const found = await survey(plan, work);
		if (!active()) return;
		const skills = await planningSkills(active);
		if (!active()) return;
		// What it asked for and was shown stays: each turn is a session of its own, so what is left out is not known.
		let read = "";
		let extra: string | undefined;
		let blocks: Record<string, string> = {};
		for (let round = 0; round < 4; round++) {
			if (!(await ensurePaid(4 - round))) return;
			const told = refinePrompt(plan, found, together(planningGuide(skills), work, read, extra));
			const text = await askAgent(path, "Refine the plan", told, skills, ASSIST_TOOL_LIMIT);
			if (!active() || text === null) return;
			blocks = readBlocks(text);
			const wanted = round < 3 ? stillToRead(parseContext(blocks.CONTEXT), told) : [];
			if (wanted.length) {
				update(path, { progress: "Reading what the agent asked for…" });
				read = together(read, await readContext(wanted)) ?? "";
				extra = undefined;
				if (!active()) return;
				continue;
			}
			const onlyAsked = Object.keys(blocks).join() === "CONTEXT";
			if (Object.keys(blocks).length && !onlyAsked) break;
			if (round > (onlyAsked ? 2 : 0)) break;
			extra = onlyAsked ? "All you asked to read is above, as far as the project has it. Reply with the QUESTIONS and CHART blocks now." : "Your last reply had none of the marker lines. Reply using only them.";
		}
		if (!active()) return;
		const questions = parseQuestions(blocks.QUESTIONS);
		// The plan as it is now: you may have kept working while the agent thought.
		const current = planOf(path) ?? plan;
		const suggestions = parseSuggestions(blocks.CHART, current);
		let questionsSaved = true;
		if (questions.length) {
			questionsSaved = savePlan(path, addQuestions(current, questions));
			if (!questionsSaved) notify("Could not save the agent's questions to the plan.", "error");
		}
		newIds.set(path, new Map());
		update(path, { suggestions });
		if (!Object.keys(blocks).length) warn(path, "The agent's reply could not be read, so there is nothing to show. Try again, or choose another model.");
		else if (!questions.length && !suggestions.length && questionsSaved) notify("The agent has no questions and no suggestions.");
	});
}

/** Stage 3: the written spec. Open questions come first: in the spike, models guessed where they had asked. */
export function writeSpec(path: string) {
	const ro = readOnlyPlanMessage(path, "write the plan doc", specPath(path));
	if (ro) return Promise.resolve(notify(ro, "error"));
	return begin(path, "spec", async () => {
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
		const open = openQuestions(plan);
		if (open.length) return notify(`Answer ${open.length === 1 ? "the open question" : `the ${open.length} open questions`} first.`);
		const ensurePaid = createPaidTurnGuard("Write plan doc", 2, active);
		if (!(await ensurePaid(2))) return;
		update(path, { progress: "Surveying the workspace…" });
		const work = await workOf(path, plan, active);
		if (!active()) return;
		const found = await survey(plan, work);
		if (!active()) return;
		const skills = await planningSkills(active);
		if (!active()) return;
		const limits = snapshot(state).settings.limits;
		const file = specPath(path);
		const originalRaw = await readPlanDoc(file);
		if (!active()) return;
		if (originalRaw === null && (await fileExists(file))) {
			if (!active()) return;
			return notify(`${rel(file, root)} exists but could not be read as text, so it will not be overwritten.`, "error");
		}
		const original = originalRaw ?? "";
		if (!active()) return;
		// With code already built, this revises the spec, and only what changed needs saying.
		const revision = revisionText(plan, original ? withoutAssumed(original.split("\n## Units")[0]!) : null);
		if (!(await ensurePaid(2))) return;
		let text = await askAgent(path, "Write the plan doc", specPrompt(plan, found, limits, together(planningGuide(skills), work, revision)), skills, ASSIST_TOOL_LIMIT);
		if (!active() || text === null) return;
		let parsed = parseSpec(text);
		const lacking = () => [!parsed.spec && "SPEC", !revision && !parsed.units.length && "UNITS", !revision && !parsed.map.length && "MAP"].filter(Boolean);
		if (lacking().length) {
			if (!(await ensurePaid(1))) return;
			text = await askAgent(path, "Write the plan doc", specPrompt(plan, found, limits, [planningGuide(skills), work, revision, `Your last reply lacked these blocks, or they did not parse as JSON: ${lacking().join(", ")}. Reply again with every block.`].filter(Boolean).join("\n\n")), skills, ASSIST_TOOL_LIMIT);
			if (!active() || text === null) return;
			parsed = parseSpec(text);
		}
		if (!active()) return;
		if (!parsed.spec) return warn(path, "The agent did not return a plan doc it could be read from. Try again, or choose another model.");
		parsed.units = inPlannedScripts(parsed.units, plan, codeFolderNow());
		// Re-read the latest plan before saving questions so concurrent edits aren't clobbered.
		const latest = planOf(path) ?? plan;
		const asked = addQuestions(latest, askedOf(parsed.questions));
		const unanswered = openQuestions(asked);
		// What the doc assumed is read and changed in the review, with the doc it belongs to. Only a question it could
		// not assume an answer to sends the doc back unread.
		const assumed = parsed.questions.filter((q) => q.assumed && unanswered.some((d) => d.question === q.question));
		if (unanswered.length > assumed.length) {
			if (!savePlan(path, asked)) return notify("Could not save the agent's questions to the plan.", "error");
			return notify("The agent has questions before it can finish the plan doc.");
		}
		const missing = unaccounted(plan, parsed.units, parsed.map, settledNodes(plan));
		const over = overLimit(plan, parsed.units, limits.codeLines);
		const checks: Check[] = [
			{ label: "Every node is accounted for", ok: !missing.length, detail: missing.length ? `nothing says what becomes of ${missing.map((n) => `"${n.text}"`).join(", ")}` : undefined },
			{ label: `Each script under ${limits.codeLines} code lines`, ok: parsed.units.some((u) => typeof u.lines === "number") ? !over.length : null, detail: over.length ? over.map((o) => `${o.script}: about ${o.lines}`).join(", ") : "by the agent's own estimate" },
			{ label: "Says what already exists", ok: /prior art/i.test(parsed.spec) },
			...(assumed.length ? [{ label: assumed.length === 1 ? "One answer was assumed" : `${assumed.length} answers were assumed`, ok: null, detail: assumed.map((q, i) => `${assumed.length > 1 ? `\n${i + 1}. ` : ""}${q.question} ${q.assumed}`).join("") }] : []),
		];
		const blocked = missing.length ? "Every node needs an answer before this can be approved. Reject it, and write it again." : over.length ? "A script goes over the size limit: the plan doc must split it (decision 0006). Reject it, and write it again." : undefined;
		let appliedText: string | null = null;
		openReview({
			title: `Plan doc: ${rel(file, root)}`,
			path: file,
			original,
			proposed: printSpec([withoutAssumed(parsed.spec), printAssumed(assumed)].filter(Boolean).join("\n\n"), parsed.units, parsed.map, planHash(plan)),
			language: "markdown",
			checks,
			blocked,
			note: `${assumed.length ? "What was assumed stands under its own heading, near the end: change a line there, or reject the doc to answer the questions yourself. " : ""}A plan doc is the build's only memory. Nothing has been built, and the code is untouched.`,
			acceptLabel: "Approve the plan doc",
			onReject: () => {
				// They are still open: the next doc is written from your answers.
				if (assumed.length && active()) savePlan(path, addQuestions(planOf(path) ?? plan, askedOf(assumed)));
			},
			onAccept: async (reviewed) => {
				if (!active()) return;
				// The assumptions you approved are answers now, and the doc is of the plan with them in it.
				const answers = assumedIn(reviewed).map((a) => ({ ...a, node: assumed.find((q) => q.question === a.question)?.node }));
				const final = answers.length ? reviewed.replace(/<!-- plan [0-9a-f]+ -->/, `<!-- plan ${planHash(withAnswers(plan, answers))} -->`) : reviewed;
				const currentRaw = await readPlanDoc(file);
				if (!active()) return;
				if (currentRaw === null && (await fileExists(file))) {
					if (!active()) return;
					throw new Error(`${rel(file, root)} exists on disk and could not be read as text, so it will not be overwritten.`);
				}
				const currentDocText = currentRaw ?? "";
				if (!sameText(currentDocText, original) && !(appliedText !== null && sameText(currentDocText, appliedText))) {
					throw new Error(`${rel(file, root)} changed while this review was open. Reject and write the plan doc again so those edits are not overwritten.`);
				}
				const roNow = readOnlyPlanMessage(path, "approve the plan doc", file);
				if (roNow) throw new Error(roNow);
				const key = canonical(file);
				const open = documents.get(key);
				if (open && !open.model.isDisposed()) {
					if (open.binary) {
						throw new Error(`${rel(file, root)} is not a text file and cannot be overwritten.`);
					}
					const eolNormalizedFinal = final.replace(/\r?\n/g, open.model.getEOL());
					if (appliedText === null || currentDocText !== eolNormalizedFinal) {
						if (!applyText(key, final)) {
							throw new Error(`${rel(file, root)} could not be updated because its editor was closed.`);
						}
						appliedText = open.model.getValue();
					}
					const saved = await save(key, { format: false });
					if (!active()) return;
					if (!saved) {
						throw new Error(`${rel(file, root)} was updated in the editor but could not be saved to disk.`);
					}
				} else {
					await backend.historyKeep(file).catch(() => {});
					if (!active()) return;
					const roAfterKeep = readOnlyPlanMessage(path, "approve the plan doc", file); if (roAfterKeep) throw new Error(roAfterKeep);
					try {
						await backend.write(file, final);
					} catch (err) {
						if (!active()) return;
						throw err;
					}
					if (active()) historyChanged.fire(canonical(file));
				}
				if (!active()) return;
				setState((s) => {
					s.treeVersion += 1;
				});
				setAssists((s) => {
					const cur = (s[path] ??= blank());
					cur.specVersion += 1;
				});
				if (answers.length && !savePlan(path, withAnswers(planOf(path) ?? plan, answers))) notify("Could not save the assumed answers to the plan.", "error");
				notify("Plan doc approved and saved.");
			},
		});
	});
}

export function answer(path: string, question: string, text: string) {
	const ro = readOnlyPlanMessage(path, "answer plan questions");
	if (ro) return void notify(ro, "error");
	const plan = planOf(path);
	if (plan) savePlan(path, answerQuestion(plan, question, text));
}

type SpecState = "none" | "current" | "stale";
/** Which chart the spec beside a plan was written for: "" where it does not say, null where there is no spec. */
const specWrittenFor = (path: string) => readPlanDoc(specPath(path)).then((text) => (text === null ? null : (specHash(text) ?? "")));
const specStateOf = (writtenFor: string | null, plan: Plan | undefined): SpecState => (writtenFor === null ? "none" : plan && planHashMatches(writtenFor, plan) ? "current" : "stale");

/** Whether a spec exists, and whether the plan has moved on from it. */
export const specState = async (path: string): Promise<SpecState> => specStateOf(await specWrittenFor(path), planOf(path));

/** The same while the plan is worked on. The spec is read when something is told of it, and not with each change of the chart. */
export function createSpecState(path: () => string, text: () => string): () => SpecState | undefined {
	const told = createPlanDocTicker(path);
	const [writtenFor] = createAsyncQuery(
		() => [path(), assistOf(path()).specVersion, told(), workspaceKey(), workspaceResetTick()] as const,
		([at]) => specWrittenFor(at),
	);
	return createMemo(() => {
		text();
		const found = writtenFor();
		return found === undefined ? undefined : specStateOf(found, planOf(path()));
	});
}

/**
 * Reactive version counter that ticks whenever the companion `.plan.md` changes on disk,
 * is saved/removed (`planDocVersion()`), or is edited/closed live in an open editor tab (`C3-6`).
 */
export function createPlanDocTicker(planPath: () => string): () => number {
	const [openTick, setOpenTick] = createSignal(0);
	createEffect(
		() => planPath(),
		(p) => {
			const companion = specPath(p);
			if (!companion || companion === p) return;
			const targetCanon = canonical(companion);
			const watched = new Map<monaco.editor.ITextModel, monaco.IDisposable>();
			const unwatch = (m: monaco.editor.ITextModel) => {
				const sub = watched.get(m);
				if (!sub) return;
				watched.delete(m);
				sub.dispose();
			};
			const watch = (m: monaco.editor.ITextModel) => {
				if (watched.has(m) || m.uri.scheme !== "file") return;
				if (canonical(m.uri.fsPath) !== targetCanon) return;
				const onChange = m.onDidChangeContent(() => setOpenTick((v) => v + 1));
				const onDispose = m.onWillDispose(() => {
					unwatch(m);
					setOpenTick((v) => v + 1);
				});
				watched.set(m, {
					dispose() {
						onChange.dispose();
						onDispose.dispose();
					},
				});
			};
			monaco.editor.getModels().forEach(watch);
			const created = monaco.editor.onDidCreateModel(watch);
			return () => {
				created.dispose();
				for (const m of [...watched.keys()]) unwatch(m);
			};
		},
	);
	return () => planDocVersion() + openTick();
}

export function acceptSuggestion(path: string, key: string) {
	const ro = readOnlyPlanMessage(path, "accept plan suggestions");
	if (ro) return void notify(ro, "error");
	const plan = planOf(path);
	const s = latestAssistOf(path).suggestions.find((x) => x.key === key);
	if (!plan || !s) return;
	const next = applySuggestion(plan, s, idsFor(path));
	if (!next) return notify("Accept the new step it connects to first.");
	if (!savePlan(path, next)) return;
	setAssists((st) => {
		const cur = (st[path] ??= blank());
		for (let i = cur.suggestions.length - 1; i >= 0; i--) {
			if (cur.suggestions[i]?.key === key) cur.suggestions.splice(i, 1);
		}
	});
}

const idsFor = (path: string) => {
	if (!newIds.has(path)) newIds.set(path, new Map());
	return newIds.get(path)!;
};

/** Declining a new step declines what connects to it. */
export function declineSuggestion(path: string, key: string) {
	setAssists((st) => {
		const cur = st[path];
		if (!cur) return;
		const s = cur.suggestions.find((x) => x.key === key);
		if (!s) return;
		const dropTemp = s.type === "node" ? s.temp : null;
		for (let i = cur.suggestions.length - 1; i >= 0; i--) {
			const x = cur.suggestions[i]!;
			if (x.key === key || (dropTemp !== null && x.type === "edge" && (x.from === dropTemp || x.to === dropTemp))) {
				cur.suggestions.splice(i, 1);
			}
		}
	});
}

/** Accepts everything as one undo step, new steps before what connects to them. */
export function acceptAll(path: string) {
	const ro = readOnlyPlanMessage(path, "accept plan suggestions");
	if (ro) return void notify(ro, "error");
	let plan = planOf(path);
	if (!plan) return;
	const order: Suggestion["type"][] = ["node", "change", "remove-edge", "edge"];
	const list = [...latestAssistOf(path).suggestions].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
	const ids = idsFor(path);
	for (const s of list) plan = applySuggestion(plan, s, ids) ?? plan;
	if (!savePlan(path, plan)) return;
	update(path, { suggestions: [] });
}

export const dismissWarning = (path: string, text: string) => {
	setAssists((s) => {
		const cur = s[path];
		if (!cur) return;
		for (let i = cur.warnings.length - 1; i >= 0; i--) {
			if (cur.warnings[i] === text) cur.warnings.splice(i, 1);
		}
	});
};
