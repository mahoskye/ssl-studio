// The Agent panel's decisions, kept free of the DOM, Monaco and the app's
// state, so the tests can run them against the recorded fake of opencode
// (test/agentPanel.test.ts). store.ts, tidy.ts and Agent.tsx supply the
// dialogs, the toasts and the backend.
import type { AgentPermissionProfile } from "../../shared/agentCustomizations";
import { lcsAnchors } from "../../shared/markdownDiff";
import { scanFencedBlocks, wrapInCodeFence } from "../../shared/markdownFences";
import { formatDiagnosticWithHint, SSL_ESSENTIALS_GUARDRAIL, type DiagnosticLike } from "../../shared/sslStarterPack";

export const errorText = (e: unknown) => String((e as { message?: unknown } | null)?.message ?? e);

const ENDED = /^session\.execution\.(succeeded|failed|interrupted)$/;

/**
 * The turn in flight, known from the moment a prompt is sent and not from its
 * first token: a local model can think for minutes before it writes anything,
 * and that wait has to be something the user can stop.
 */
export class Turns {
	private asking = 0;
	private live = new Set<string>();
	private wanted = false;

	constructor(private interrupt: (sessionID: string) => Promise<unknown>) {}

	/** A prompt is on its way, or its turn is running. */
	get busy() {
		return this.asking > 0;
	}

	/** Stop was asked for and the turn has not ended yet. */
	get stopping() {
		return this.wanted;
	}

	/** An ask starts. A kept session is known at once; a new one when the adapter reports it. */
	begin(sessionID?: string) {
		this.asking++;
		if (sessionID) this.live.add(sessionID);
	}

	/** The ask returned, however it went. */
	end() {
		this.asking = Math.max(0, this.asking - 1);
		if (this.asking) return;
		this.live.clear();
		this.wanted = false;
	}

	/** Replaces a stale pre-bound session ID when the backend falls back to creating a fresh session for the active turn. */
	rebind(fromSessionID: string | null | undefined, toSessionID: string) {
		if (!toSessionID || !this.asking) return;
		if (fromSessionID && fromSessionID !== toSessionID) this.live.delete(fromSessionID);
		const fresh = !this.live.has(toSessionID);
		this.live.add(toSessionID);
		if (this.wanted && fresh) void this.interrupt(toSessionID).catch(() => {});
	}

	/** One of the adapter's events (src/bun/agent.ts sends them for the IDE's own sessions only). */
	event(type: string, data: { sessionID?: string } | null | undefined) {
		const sessionID = data?.sessionID;
		if (!sessionID || !this.asking) return;
		if (ENDED.test(type)) return void this.live.delete(sessionID);
		if (type !== "session" && !type.startsWith("session.")) return;
		const fresh = !this.live.has(sessionID);
		this.live.add(sessionID);
		// Stop was pressed before there was anything to stop. An interrupt that
		// lands before the prompt does nothing, so it is sent again when the turn starts.
		if (this.wanted && (fresh || /\.started$/.test(type))) void this.interrupt(sessionID).catch(() => {});
	}

	/**
	 * Stops the turn. "waiting" means opencode has no session for it yet (it is
	 * starting, or checking skills): the turn is stopped as soon as it has one.
	 */
	async stop(): Promise<"stopped" | "waiting" | "idle"> {
		if (!this.asking) return "idle";
		this.wanted = true;
		const sessions = [...this.live];
		await Promise.all(sessions.map((sessionID) => this.interrupt(sessionID).catch(() => {})));
		return sessions.length ? "stopped" : "waiting";
	}
}

export const USE_IT = "Use it";
export const MINE = "It runs on my own machine";

type ModelLike = { providerID: string; id: string; name: string; local: boolean };
export const modelRef = (m: { providerID: string; id: string }) => `${m.providerID}/${m.id}`;

/** The models of one heading in the list to choose from. */
export type ModelGroup<M> = { label: string; local: boolean; models: M[] };

/**
 * The models under headings, for a list that may be hundreds long: those on
 * this machine first, under one heading whichever provider serves them, then
 * each other provider by name with its own. Within a heading, by name.
 */
export function groupModels<M extends ModelLike>(models: readonly M[]): ModelGroup<M>[] {
	const byName = (a: M, b: M) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
	const local = models.filter((m) => m.local).sort(byName);
	const providers = [...new Set(models.filter((m) => !m.local).map((m) => m.providerID))].sort((a, b) => a.localeCompare(b));
	return [
		...(local.length ? [{ label: "On this machine", local: true, models: local }] : []),
		...providers.map((id) => ({ label: `${id}: may cost money`, local: false, models: models.filter((m) => !m.local && m.providerID === id).sort(byName) })),
	];
}

/**
 * What choosing a model comes to: the model to save, or null when the user
 * backed out of a paid one, in which case nothing is saved and the list must
 * go back to showing the model still in use.
 */
export async function decideModel(ref: string, models: ModelLike[], choose: (title: string, buttons: string[], options?: { danger?: string }) => Promise<string | null>): Promise<{ model: string; own: boolean } | null> {
	const trimmed = ref.trim();
	if (trimmed === "") return { model: "", own: false };
	const lower = trimmed.toLowerCase();
	const model = models.find((m) => modelRef(m).toLowerCase() === lower);
	if (model?.local) return { model: modelRef(model), own: false };
	const title = model
		? `${model.name} (${model.providerID}) is not a local model and may cost money. Use it for new agent sessions?`
		: `${trimmed} is not confirmed as a local model and may cost money. Use it for new agent sessions?`;
	const answer = await choose(title, [USE_IT, MINE], { danger: USE_IT });
	if (answer !== USE_IT && answer !== MINE) return null;
	// Remembered for this user: the model counts as local from now on, and is not asked about again.
	return { model: model ? modelRef(model) : trimmed, own: answer === MINE };
}

function fenceLangFor(file: string): string {
	const lower = file.toLowerCase();
	if (/\.(ssl|srvscr|ds)$/.test(lower)) return "ssl";
	if (/\.sql$/.test(lower)) return "sql";
	if (/\.(md|markdown)$/.test(lower)) return "markdown";
	if (/\.(json|jsonc)$/.test(lower)) return "json";
	if (/\.(xml|xfd|xsd|xsl|wsdl|config|svg)$/.test(lower)) return "xml";
	if (/\.(csv|tsv|tab)$/.test(lower)) return "csv";
	if (/\.ya?ml$/.test(lower)) return "yaml";
	if (/\.toml$/.test(lower)) return "toml";
	if (/\.tsx?$/.test(lower)) return "typescript";
	if (/\.jsx?$/.test(lower)) return "javascript";
	if (/\.html?$/.test(lower)) return "html";
	if (/\.css$/.test(lower)) return "css";
	return "";
}

/**
 * A question as it is sent: the work it is for, then the question, then the
 * code it is about. Adapts tool/edit framing to the active persona's
 * execution profile (`sandbox` default, `read-only`, or `interactive`; ADR 0058).
 */
const WITH_READING_TOOLS = [
	"You have tools for this project: editor_read, editor_search, editor_reference and editor_check. You cannot change files. What is written above is as it is now: read only what is not there.",
];

/** How the agent works on the project with the app's tools (ADR 0076). Whole scripts in the conversation were what this did away with. */
const WITH_EDITOR_TOOLS = [
	"You have tools for this project: editor_read, editor_search, editor_reference, editor_edit, editor_create and editor_check. What is written above is as it is now: read only what is not there. What SSL has and how it is called is in editor_reference, not in the project: do not search the project for examples of it, and make no file to try it out.",
	"If code is to change, or a file is to be made, call editor_edit or editor_create at once: no code and no analysis in your answer before or after it. Where the tool's answer names something that your change broke, put it right with another edit. Rename nothing, and change no other line than what is asked needs. Then say in one to three sentences what is different now, without the code: the user sees it in the editor.",
	"You cannot run anything here, neither SSL nor SQL nor a test, and a search does not count or add up. Nor can you commit or push: what you made is written, not committed. A number that you were not given and have not read does not go into a test, a document or your answer as if it were known: leave the place out, and say which number the user has to find. Write nowhere that something was worked out, tested or works when nobody has run it. When you wrote code or a test, end with what the user still has to run.",
	"What you are unsure of, or could not check, goes into your answer: no comment in the code and no line of a document says it. Tick no point of a ticket that says something runs, holds or was compared, for you have not seen it: name those points in your answer.",
	"If the user asks a question, answer it and change nothing.",
];

/** What a turn is asked that the app ended because it went round in circles (listener.ts): it had made its changes, and said nothing. */
export const CLOSING_WORDS =
	"Stop here. Call no tool: none answers any more. Say to the user, in one to four sentences and nothing else: which files you changed and what is different now, what of the question is still open, and what nobody has run or checked. Do not say that something is done that is not.";

export function composeQuestion(
	question: string,
	code?: { file: string; label: string; code: string; calledAs?: string } | null,
	work?: string,
	options?: { permissionProfile?: AgentPermissionProfile; editorTools?: boolean; takenBack?: readonly string[] },
): string {
	const profile: AgentPermissionProfile = options?.permissionProfile ?? "sandbox";
	const parts = [
		...(work ? [work, "", "THE QUESTION:"] : []),
		// It goes by what the conversation says, where its own change is the last word on those files.
		...(options?.takenBack?.length ? [`I have undone what you changed in ${options.takenBack.join(", ")}: there it is as it was before your change.`] : []),
		question,
	];
	if (code) parts.push("", `About this code from ${code.file}, ${code.label}:`, wrapInCodeFence(code.code, fenceLangFor(code.file)));
	if (code?.calledAs) parts.push("", code.calledAs);
	if (options?.editorTools) {
		parts.push("", ...(profile === "read-only" ? WITH_READING_TOOLS : WITH_EDITOR_TOOLS), "Do what is asked and nothing beside it. Begin with the answer itself, not with how you will go about it.");
	} else if (profile === "read-only") {
		parts.push(
			"",
			"You are in read-only mode in SSL Studio: you can read and search workspace files to verify facts, but you cannot edit files or run shell commands. When proposing edits, return one complete fenced code block or a single-file unified diff for Review diff.",
		);
	} else if (profile === "interactive") {
		parts.push(
			"",
			"You are in interactive mode in SSL Studio: workspace read/search is available, and file edits or shell commands ask the user for approval first. Prefer minimal, targeted edits.",
		);
	} else if (code || work) {
		parts.push(
			"",
			`You cannot read files in this session; answer from ${code && work ? "the code and the documents above" : code ? "the code above" : "the documents above"}.`,
			"Do what is asked and nothing beside it: no code that was not asked for. Begin with the answer itself, not with how you will go about it.",
		);
		// What the review goes by to put a block in its place (`blocksInPlace`). A whole procedure for one moved line
		// took a local model twice as long to write.
		if (!code || /\.(?:ssl|srvscr|ds)$/i.test(code.file)) parts.push(
			"If you change code, show each changed place once, in a ```ssl block of its own that begins and ends with two unchanged lines, copied exactly: the app puts it where those lines stand. A new script is written whole in one ```ssl block, under a line `New file: ` with its path. Quote other code `inline`.",
		);
	}
	return parts.join("\n");
}

/**
 * Formats a non-sending repair prompt for ReviewView's "Fix with Agent" action (ADR 0058):
 * lists failed checks, optional diagnostic detail notes, and the current proposed code block.
 */
export function buildReviewFixPrompt(input: {
	title: string;
	fileLabel?: string;
	checks: readonly { label: string; ok: boolean | null; detail?: string }[];
	proposed: string;
	language?: string;
	note?: string;
	blocked?: string;
	maxCodeChars?: number;
}): string {
	const failed = input.checks.filter((c) => c.ok === false);
	const target = input.fileLabel?.trim() || input.title;
	const maxChars = input.maxCodeChars ?? 6000;
	const lang = input.language?.trim() || (input.fileLabel ? fenceLangFor(input.fileLabel) : "");
	const trimmedCode = input.proposed.trim();
	const snippet =
		trimmedCode.length > maxChars
			? `${trimmedCode.slice(0, maxChars)}\n/* … truncated (${trimmedCode.length - maxChars} chars omitted);`
			: trimmedCode;
	const lines: string[] = [
		`Fix the failed checks from "${input.title}"${input.fileLabel ? ` on \`${input.fileLabel}\`` : ""} and return one clean updated ${lang ? `\`\`\`${lang}` : "fenced code"} block ready for Review diff:`,
	];
	if (input.blocked?.trim()) {
		lines.push("", `Blocked reason: ${input.blocked.trim()}`);
	}
	if (failed.length) {
		lines.push("", "Failed checks:");
		for (const c of failed) {
			lines.push(`- ${c.label}${c.detail ? `: ${c.detail}` : ""}`);
		}
	}
	if (input.note?.trim()) {
		lines.push("", "Diagnostic details:", input.note.trim());
	}
	if (snippet) {
		lines.push("", `Current proposed text for ${target}:`, wrapInCodeFence(snippet, lang));
	}
	return lines.join("\n");
}

/** Pure Tidy prompt builder (shared by `tidy.ts` and unit tests with zero Monaco/DOM dependency; ADR 0058). */
const VERIFY_REPLY = [
	"Reply with the verification report in one ```markdown block, in exactly this form and no longer:",
	"Result: holds (or: needs correction)",
	"- `<procedure, or script body>`: <what the diff shows was changed> - holds (or: restore, or: needs correction) - <the path you followed to know it>",
	"Tests: <the tests that a change touches, or the one case worth adding, or none>",
	"Left to decide: <a question only the user can answer, or none>",
	"Write one \"-\" line for each change in the diff, of 40 words at most. For a removed check, name the input that would have met it and say what happens to that input now. What a database call, a file or another script gives back can be NIL: when the last check of such a value was removed, the change is \"restore\", whatever the log says. A value that the note calls guaranteed by callers needs no check. The diff is all that was changed: a change that only the note's log names was made earlier or not at all, so leave it out. SSL Studio has checked the findings, the call targets and the public names itself: do not repeat them. This form takes the place of the report that the skill describes.",
].join("\n");

/** The lines two texts differ in, each stretch under where it stands in the later one, with a line of what is around it. */
export function changedLines(before: string, after: string): string {
	const [a, b] = [before.split(/\r?\n/), after.split(/\r?\n/)];
	const out: string[] = [];
	let [i, j] = [0, 0];
	for (const [x, y] of [...lcsAnchors(a, b), [a.length, b.length] as const]) {
		if (x > i || y > j) {
			out.push(`@@ line ${j + 1} @@`, ...(j ? [`  ${b[j - 1]}`] : []), ...a.slice(i, x).map((line) => `- ${line}`), ...b.slice(j, y).map((line) => `+ ${line}`), ...(y < b.length ? [`  ${b[y]}`] : []));
		}
		[i, j] = [x + 1, y + 1];
	}
	return out.join("\n");
}

const EDITS_FORM = [
	"<<<<<<< SEARCH",
	"the lines as they stand in it now, copied exactly",
	"=======",
	"the lines that take their place (none, to remove them)",
	">>>>>>> REPLACE",
	"SSL Studio finds the SEARCH lines and puts the others there, so they must stand in it once: where they do not, add the line above or below to both parts. Keep each edit small, but take whole lines and never shorten with \"...\". The edits do not overlap.",
];
const EDITS_REPLY = [
	"Do not write out the file. Reply with one edit for each place this step changes, all in one ```ssl block, in exactly this form:",
	...EDITS_FORM,
	"When nothing should change, reply with the single word UNCHANGED instead of the edits.",
	"Then this step's change-log entry for the context note in one ```markdown block, and nothing else. This form takes the place of the complete file that the skill asks for.",
].join("\n");

/** Asks for the findings in a script to be put right, as edits: a turn of seconds, where writing it again takes a minute. */
/** `functions`: every function there is (`sslFunctions`), for a finding of one that there is not. */
export function mendPrompt(code: string, findings: readonly DiagnosticLike[], functions?: string | null): string {
	const lines = code.split(/\r?\n/);
	return [
		"The language server found faults in this SSL script. Put right what it names, and change nothing else.",
		"",
		"```ssl",
		code.trimEnd(),
		"```",
		"",
		"WHAT IT FOUND:",
		// Of a function that is not there, the hint says how to call a script. With the functions to choose from it leads astray.
		...findings.slice(0, 25).map((f) => `- ${functions && f.code === "direct_procedure_call" ? `ERROR Line ${f.line}: SSL has no function ${/'[^']+'/.exec(f.message)?.[0] ?? "of this name"}` : formatDiagnosticWithHint(f)}\n  the line: ${lines[f.line - 1]?.trim() ?? ""}`),
		"",
		...(functions ? [`THE FUNCTIONS OF SSL (? marks what may be left out). There are no others. In the place of a name that is not known, put the one of these that does the same, with its parameters in this order. Do not turn it into an ExecFunction or a DoProc: the script or procedure that would call is not there either.\n${functions}`, ""] : []),
		SSL_ESSENTIALS_GUARDRAIL,
		"",
		"YOUR TASK: Reply with one edit for each place that has to change, all in one ```ssl block and nothing else, in exactly this form:",
		...EDITS_FORM,
		"A comment that ends with */ swallows the code below it, and then a :ENDIF or :NEXT further down is said to be stray. Take the */ away and put a semicolon in its place, so that `/* get the rows */` becomes `/* get the rows;`, and leave the block as it is. A name that nothing declares is added to the :DECLARE of the procedure, or the script body, that it stands in. A :DECLARE takes names only: an array of n rows is made on a line of its own, `aRows := ArrayNew(n);`.",
	].join("\n");
}

/**
 * The lines at which a passage stands, none when it does not; null for a passage with nothing in it. Empty lines around
 * both sides are taken off them, and a line that stays is left as the file has it.
 */
function placesOf(ours: readonly string[], search: string[], put: string[]): number[] | null {
	// Empty lines around the searched ones say nothing of where they stand.
	while (search.length && !search[0]!.trim() && !(put[0] ?? "").trim()) search.shift(), put.shift();
	while (search.length && !search.at(-1)!.trim() && !(put.at(-1) ?? "").trim()) search.pop(), put.pop();
	if (!search.some((line) => line.trim())) return null;
	const where = (as: (line: string) => string) => ours.flatMap((_, n) => (search.every((line, k) => ours[n + k] !== undefined && as(ours[n + k]!) === as(line)) ? [n] : []));
	// Copied with other margins, the place is as clear.
	for (const as of [(line: string) => line.trimEnd(), (line: string) => line.trim()]) {
		const places = where(as);
		if (!places.length) continue;
		const kept = new Map(search.map((line, k) => [as(line), ours[places[0]! + k]!]));
		for (const [k, line] of put.entries()) put[k] = kept.get(as(line)) ?? line;
		return places;
	}
	return [];
}

/** A text with one passage of whole lines in the place of another, or how many places that has when it is not one. */
export function passageReplaced(text: string, from: string, to: string): string | number {
	const ours = text.split("\n");
	const [search, put] = [from.split("\n"), to.split("\n")];
	const places = placesOf(ours, search, put) ?? [];
	if (places.length !== 1) return places.length;
	// Nothing comes in its place: its lines go, and leave no empty one.
	ours.splice(places[0]!, search.length, ...(put.length === 1 && !put[0] ? [] : put));
	return ours.join("\n");
}

/**
 * A text with the edits of a reply made in it (`EDITS_REPLY`). Undefined when the reply has none. Null when one cannot be
 * made, since its lines stand nowhere, or in more than one place, or another edit has them: half of a step is not the step.
 * `partly`, for faults put right each by itself and looked for again: an edit with no place is left out, and one with
 * several is made in each, since lines that read the same have the same fault.
 */
export function editsIn(text: string, reply: string, partly = false): string | null | undefined {
	const [ours, theirs] = [text.split(/\r?\n/), reply.split(/\r?\n/)];
	const made: { from: number; to: number; put: string[] }[] = [];
	for (let at = 0; at < theirs.length; at++) {
		if (!/^<{5,}\s*SEARCH\s*$/.test(theirs[at]!)) continue;
		const middle = theirs.findIndex((line, n) => n > at && /^={5,}\s*$/.test(line));
		const end = theirs.findIndex((line, n) => n > middle && /^>{5,}\s*REPLACE\s*$/.test(line));
		if (middle < 0 || end < 0) return null;
		const [search, put] = [theirs.slice(at + 1, middle), theirs.slice(middle + 1, end)];
		const places = placesOf(ours, search, put);
		if (!places) {
			if (partly) continue;
			return null;
		}
		const taken = (from: number) => made.some((other) => from <= other.to && other.from < from + search.length);
		if (!partly && (places.length !== 1 || taken(places[0]!))) return null;
		for (const from of places) if (!taken(from)) made.push({ from, to: from + search.length - 1, put });
		at = end;
	}
	if (!made.length) return undefined;
	for (const { from, to, put } of made.toSorted((a, b) => b.from - a.from)) ours.splice(from, to - from + 1, ...put);
	return ours.join(text.includes("\r\n") ? "\r\n" : "\n");
}

/**
 * Where a script's procedures stand and which of its lines call them, as the language server has it. A model that is
 * asked for these counts the lines itself, and is wrong: `GetLimits` "called at line 14" was called at 34.
 */
export function procedureOutline(spans: readonly { name: string; startLine: number; endLine: number }[], calls: readonly { target: string; line?: number }[], unused: readonly { message: string; line: number }[] = []): string {
	const idle = unused.length ? [`NEVER USED IN THIS FILE (from the language server): ${unused.map((f) => `${f.message.replace(/\.$/, "")} (line ${f.line})`).join("; ")}.`] : [];
	if (!spans.length) return idle.join("\n");
	const rows = spans.map((span) => {
		const lines = calls.filter((call) => call.line && call.target.toLowerCase().split(".").at(-1) === span.name.toLowerCase()).map((call) => call.line!);
		return `- ${span.name}: lines ${span.startLine + 1}-${span.endLine + 1}, ${lines.length ? `called in this file at ${lines.length === 1 ? "line" : "lines"} ${lines.toSorted((a, b) => a - b).join(", ")}` : "not called in this file"}`;
	});
	return ["PROCEDURES OF THIS FILE (from the language server; take line numbers from here, do not count them):", ...rows, ...idle].join("\n");
}

export function buildTidyPrompt(input: {
	step: { skill: string; title: string; kind: "note" | "code" | "report" };
	index: number;
	fileRel: string;
	noteRel: string;
	text: string;
	note: string | null;
	outline?: string;
	/** What the steps before this one changed (`changedLines`), for the step that verifies them. */
	changes?: string;
	/** Ask for the changed places of the script only (`editsIn`), not for all of it. */
	places?: boolean;
	found?: string;
	workContext?: string;
	baselineDiagnostics?: string;
	skillFallback?: string;
}): string {
	const reply =
		input.step.kind === "note"
			? "Reply with the complete context note in one ```markdown block, and nothing else."
			: input.step.kind === "code"
				? input.places
					? EDITS_REPLY
					: "Reply with the whole file after this step's changes in one ```ssl block (or the single word UNCHANGED when nothing should change), then this step's change-log entry for the context note in one ```markdown block."
				: VERIFY_REPLY;
	// What the steps share comes first and the step last: a server that keeps the start of a prompt reads the file once
	// for all of them, and the model has what it is to do in front of it when it begins to write.
	return [
		"This is one step of the SSL cleanup sequence on the file below. The step is at the end.",
		"You are inside SSL Studio. In this session you cannot read, search or write files: everything the step needs is below, and SSL Studio will save what you return after the user reviews it. Work only from this message.",
		"",
		`FILE ${input.fileRel} (${input.text.split("\n").length} lines, complete):`,
		"```ssl",
		input.text,
		"```",
		...(input.outline ? ["", input.outline] : []),
		...(input.workContext ? ["", input.workContext] : []),
		...(input.found ? ["", "CALLERS SSL Studio found (language server references, and a text search for the script name; scope: the open workspace):", "```", input.found, "```"] : []),
		...(input.baselineDiagnostics ? ["", input.baselineDiagnostics] : []),
		...(input.changes ? ["", "WHAT THE SEQUENCE CHANGED (- as it was, + as it is now; this is all of it):", "```diff", input.changes, "```"] : []),
		...(input.note ? ["", `CONTEXT NOTE ${input.noteRel}:`, "```markdown", input.note, "```"] : []),
		...(input.step.kind === "code" ? ["", SSL_ESSENTIALS_GUARDRAIL] : []),
		...(input.skillFallback ? ["", input.skillFallback] : []),
		"",
		`YOUR TASK: Run step ${input.index + 1} of 6 of the SSL cleanup sequence (skill ${input.step.skill}) on ${input.fileRel}, and nothing of the other steps.`,
		reply,
	].join("\n");
}

/** Why the app ended a turn, or that the user did. */
export type TurnEnd = "succeeded" | "failed" | "timeout" | "interrupted" | "stopped by you" | { because: string };

/**
 * How a turn ended and what it took, a line each. A provider counts tokens when a reply is whole, so one that was
 * stopped may come with none: "0 in / 0 out" and "Step interrupted" said of it that nothing was sent, and why twice.
 */
export function turnNote(outcome: TurnEnd | (string & {}), reply: { tokens?: { input: number; output: number }; cost?: number; error?: string }): string {
	const counted = reply.tokens && (reply.tokens.input > 0 || reply.tokens.output > 0);
	const n = (count: number) => count.toLocaleString("en-US");
	const took = [counted ? `${n(reply.tokens!.input)} tokens in, ${n(reply.tokens!.output)} out` : "", reply.cost ? `cost ${reply.cost}` : ""].filter(Boolean).join(", ");
	const [head, why] =
		typeof outcome === "object" ? ["Stopped by the app", outcome.because]
		: outcome === "succeeded" ? [reply.error ? "Done, with an error" : "", reply.error ?? ""]
		: outcome === "stopped by you" ? ["Stopped by you", ""]
		: outcome === "timeout" ? ["No answer in time", reply.error ?? ""]
		: outcome === "interrupted" ? ["Broken off before it was done", reply.error ?? ""]
		: ["The agent could not answer", reply.error ?? ""];
	return [head, why, took].filter(Boolean).join("\n");
}

/**
 * What to say when a prompt looks cut: a model's context limit drops what
 * does not fit with no error, and the count of tokens it took gives it away.
 * In a kept conversation it is the start that goes: the ticket, the earlier
 * questions. Null when nothing looks cut.
 */
export function cutNote(cut: boolean, kept: boolean): string | null {
	if (!cut) return null;
	return `This prompt looks cut off: the model took in exactly as much as its context holds, or less than it was sent, so it missed part of it${kept ? ", most likely the start of this conversation: the ticket and the earlier questions" : ""}. With Ollama, set a larger context (docs/INSTALL.md)${kept ? ", or start a new conversation" : ""}.`;
}

export const NOT_SENT = "Not sent, because the reply before it was stopped or failed. Send it when you are ready.";

/** A question that is asked when the reply ends, as in VS Code: with the file, the place in it and the ticket it was written about. */
export type Waiting = { text: string; path: string | null; ticket: string; at?: { lineNumber: number; column: number } | null };

/**
 * One more question for the agent at work. They go as one, as a reply takes minutes and what is added is mostly about the
 * same. A command is one by itself, and so is a question about another file or ticket: it would be asked about the wrong one.
 */
export function waitsWith(waiting: readonly Waiting[], next: Waiting): Waiting[] {
	const before = waiting.at(-1);
	const same = before && before.path === next.path && (!before.ticket || !next.ticket || before.ticket === next.ticket) && ![before, next].some(({ text }) => typedCommand(text));
	return same ? [...waiting.slice(0, -1), { ...next, text: `${before.text}\n\n${next.text}`, ticket: next.ticket || before.ticket }] : [...waiting, next];
}

/** The project's scripts by path, those beside the open one first, in as many lines as fit. */
export function scriptsSaid(paths: readonly string[], open: string, most: number): string {
	if (!paths.length) return "THE PROJECT HAS NO SCRIPTS YET. There is none to look for or to go by: what you make is the first.";
	const folder = open.slice(0, open.lastIndexOf("/") + 1);
	const near = (path: string) => Number(Boolean(folder) && path.startsWith(folder));
	const said: string[] = [];
	let used = 0;
	for (const path of paths.toSorted((a, b) => near(b) - near(a) || a.localeCompare(b))) {
		if ((used += path.length + 3) > most) break;
		said.push(`- ${path}`);
	}
	const more = paths.length - said.length;
	return ["THE PROJECT'S SCRIPTS AND DATA SOURCES. Name none that is not here, unless you say that it is still to be written:", ...said, ...(more ? [`- … and ${more} more, not listed`] : [])].join("\n");
}

/** The command a question begins with (`/name and what is said to it`), by its name in small letters; what is said may run over lines. */
export function typedCommand(question: string): { name: string; args: string } | null {
	const [, name, args] = /^\/([A-Za-z0-9._-]+)(?:\s+([\s\S]*))?$/.exec(question.trim()) ?? [];
	return name ? { name: name.toLowerCase(), args: (args ?? "").trim() } : null;
}

/** How far from the end still counts as at the end. */
const NEAR_END = 24;
/**
 * Whether the conversation goes on following its end after a scroll event. Only scrolling up lets go of it: the event
 * comes after the fact, and a conversation that grew in between is far from its end without anybody having scrolled.
 */
export function followsEnd(at: { scrollTop: number; scrollHeight: number; clientHeight: number }, was: { pinned: boolean; top: number }): { pinned: boolean; top: number } {
	const atEnd = at.scrollHeight - at.scrollTop - at.clientHeight < NEAR_END;
	return { pinned: atEnd || (was.pinned && at.scrollTop >= was.top), top: at.scrollTop };
}

/** What Send does with the draft: it goes out, or it waits for the reply to end. */
export function composerSend(draft: string, busy: boolean): { send?: string; wait?: string; draft: string } {
	const question = draft.trim();
	// A slash alone asks for the list of commands, and nothing of the agent.
	if (!question || question === "/") return { draft };
	return { ...(busy ? { wait: question } : { send: question }), draft: "" };
}

export type StepState = "pending" | "running" | "review" | "accepted" | "rejected" | "unchanged" | "failed";

/** A tidy step's button: what it says, and why it cannot be pressed when it cannot. */
export function stepAction(step: StepState, at: { busy: boolean; reviewOpen: boolean }): { label: string; disabled: boolean; title?: string } {
	if (step === "running") return { label: "Running…", disabled: true, title: "This step is running. Stop this reply to cancel it." };
	if (step === "review")
		return at.reviewOpen
			? { label: "In review", disabled: true, title: "This step's proposal is open for review. Accept or reject it there." }
			: { label: "Show review", disabled: false, title: "Open this step's proposal for review again" };
	const label = step === "pending" ? "Run" : step === "failed" || step === "rejected" ? "Try again" : "Run again";
	return at.busy ? { label, disabled: true, title: "The agent is still working on the last request." } : { label, disabled: false };
}

export type Reporter = { notify: (text: string, kind: "info" | "error") => void; log: (line: string) => void };

/**
 * Runs work whose promise nobody waits for (a button's handler). A failure is
 * shown, written to Output, and handed to `failed`, which puts whatever was
 * "running" into a state the user can try again from.
 */
export async function attempt<T>(what: string, work: () => T | Promise<T>, io: Reporter, failed?: (message: string) => void): Promise<T | undefined> {
	try {
		return await work();
	} catch (e) {
		const message = errorText(e);
		failed?.(message);
		// An error toast is written to Output by `notify` itself. What is added here is where it
		// came from, on one line: the first frames of the stack, when there is one.
		io.notify(`${what}: ${message}`, "error");
		const frames = e instanceof Error && e.stack ? e.stack.split("\n").map((line) => line.trim()).filter((line) => line && !line.includes(message)).slice(0, 3) : [];
		io.log(`${what}${frames.length ? ` (${frames.join(" < ")})` : ""}`);
		return undefined;
	}
}

export type ContextSliceBreakdown = { label: string; chars: number; status: "pending" | "edited" | "sent" | "dropped" };

export type PreparedContextResult = {
	text: string;
	labels: string[];
	slices: Map<string, string>;
	breakdown: ContextSliceBreakdown[];
	/** Labels of context slices omitted because the context character budget was full. */
	dropped: string[];
};

/** Fast deterministic content fingerprint so mid-session edits to tickets/specs/files trigger an automatic delta re-send. */
export function hashContextText(s: string): string {
	let h = 2166136261 >>> 0;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return `${s.length}:${h.toString(36)}`;
}

/**
 * Incrementally enforces `maxChars` as context slices are added so slices that
 * do not fit are never added to `slices` / `labels` or permanently marked sent,
 * while recording dropped labels so the UI can warn the user clearly.
 */
export function createContextAccumulator(
	alreadySent: ReadonlyMap<string, string>,
	maxChars: number,
	truncate: (text: string, limit: number) => string,
) {
	const parts: string[] = [];
	const labels: string[] = [];
	const dropped: string[] = [];
	const slices = new Map<string, string>();
	const breakdown: ContextSliceBreakdown[] = [];
	let usedChars = 0;

	const addSlice = (key: string, label: string, content: string): boolean => {
		const trimmed = content.trim();
		if (!trimmed) return false;
		const h = hashContextText(trimmed);
		const prev = alreadySent.get(key);
		if (prev === h) {
			breakdown.push({ label, chars: 0, status: "sent" });
			return false;
		}
		const sep = parts.length ? 2 : 0; // "\n\n"
		const remaining = maxChars - usedChars - sep;
		let piece = trimmed;
		if (piece.length > remaining) {
			if (parts.length > 0 || maxChars <= 0) {
				dropped.push(label);
				breakdown.push({ label, chars: trimmed.length, status: "dropped" });
				return false;
			}
			piece = truncate(trimmed, maxChars);
		}
		parts.push(piece);
		usedChars += sep + piece.length;
		labels.push(prev ? `${label} (updated)` : label);
		slices.set(key, h);
		breakdown.push({ label, chars: piece.length, status: prev ? "edited" : "pending" });
		return true;
	};

	const finish = (): PreparedContextResult => ({
		text: parts.join("\n\n"),
		labels,
		slices,
		breakdown,
		dropped,
	});

	return { addSlice, finish };
}

export type FencedBlock = { lang: string; code: string };

/**
 * Fence-depth-aware Markdown block extractor supporting ``` and ~~~ fences and
 * nested blocks. `scanFencedBlocks` already excludes the opening/closing fence
 * newlines, so real leading/trailing blank lines inside a block (including blank
 * diff context lines) are preserved intact.
 */
/** A script a reply writes as a new file: the path it names, and the block under it. */
export type NewFile = { path: string; code: string };

/** The new files of a reply (`New file: ` with a path, over a block), and the reply without them, which is what is left to change in the open script. */
export function newFilesIn(reply: string): { files: NewFile[]; rest: string } {
	const lines = reply.replace(/\r\n/g, "\n").split("\n");
	const files: NewFile[] = [];
	const taken = new Set<number>();
	for (const block of scanFencedBlocks(reply)) {
		let at = block.startLine - 1;
		while (at >= 0 && !lines[at]!.trim()) at--;
		const path = /^[\s#*-]*new file:?[\s*]*:?\s*[`"]?([^`"*]+?)[`"]?[\s*]*$/i.exec(lines[at] ?? "")?.[1]?.trim().replace(/\\/g, "/").replace(/^\.\//, "");
		// A path that leaves the folder, or starts elsewhere, is not one to write to.
		if (!path || !block.code.trim() || !/\.[a-z0-9]+$/i.test(path) || /^([a-z]:|\/|~)/i.test(path) || path.split("/").some((part) => !part || part.startsWith("."))) continue;
		files.push({ path, code: block.code });
		for (let n = at; n <= block.endLine; n++) taken.add(n);
	}
	return { files, rest: lines.filter((_, n) => !taken.has(n)).join("\n") };
}

export function extractFencedBlocks(markdown: string): FencedBlock[] {
	const blocks: FencedBlock[] = [];
	for (const b of scanFencedBlocks(markdown)) {
		if (b.code.trim().length > 0) blocks.push({ lang: b.lang, code: b.code });
	}
	return blocks;
}

type ParsedDiffHeader = { ok: true; path: string | null; isAbsolute: boolean } | { ok: false };

function parseDiffHeaderPath(raw: string, gitPrefix: "a/" | "b/"): ParsedDiffHeader {
	let s = raw.split("\t")[0]!.trim();
	if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
		s = s.slice(1, -1).replace(/\\(["\\])/g, "$1");
	}
	if (!s || s.includes("\0")) return { ok: false };
	if (s === "/dev/null") return { ok: true, path: null, isAbsolute: false };
	let norm = s.replace(/\\/g, "/");
	if (norm.startsWith(gitPrefix)) norm = norm.slice(gitPrefix.length);
	while (norm.startsWith("./")) norm = norm.slice(2);
	if (!norm) return { ok: false };
	const segments = norm.split("/").filter((seg) => seg.length > 0);
	if (!segments.length || segments.some((seg) => seg === "..")) return { ok: false };
	const isAbsolute = norm.startsWith("/") || /^[A-Za-z]:\//.test(norm);
	return { ok: true, path: norm, isAbsolute };
}

function diffHeaderMatchesTarget(header: { path: string; isAbsolute: boolean }, targetPath: string): boolean {
	const targetNorm = targetPath.replace(/\\/g, "/").toLowerCase();
	const hdrNorm = header.path.toLowerCase();
	if (header.isAbsolute) {
		return targetNorm === hdrNorm;
	}
	const targetRel = targetNorm.replace(/^\/+/, "");
	return targetRel === hdrNorm || targetRel.endsWith(`/${hdrNorm}`);
}

/**
 * Applies a single-file unified diff onto `original`; returns `null` if the diff
 * spans multiple files, targets a mismatched or traversal path, has invalid hunk
 * counts, applies `@@ -0,0` to a non-empty file, or fails to match context.
 * Preserves the original file's CRLF/LF line endings.
 */
export function applySimpleUnifiedDiff(
	original: string,
	diffText: string,
	targetPath?: string,
	extraTargetPaths: readonly string[] = [],
): string | null {
	const eol = original.includes("\r\n") ? "\r\n" : "\n";
	const hasTrailingNewline = original.endsWith("\n");
	const normalizedOrig = original.replace(/\r\n/g, "\n");
	const origLines =
		normalizedOrig === ""
			? []
			: hasTrailingNewline
				? normalizedOrig.slice(0, -1).split("\n")
				: normalizedOrig.split("\n");
	const diffLines = diffText.replace(/\r\n/g, "\n").split("\n");

	type Hunk = {
		oldStart: number;
		oldCount: number;
		newStart: number;
		newCount: number;
		lines: string[];
		seenOld: number;
		seenNew: number;
		noNewlineAfterOld: boolean;
		noNewlineAfterNew: boolean;
	};

	const hunks: Hunk[] = [];
	let cur: Hunk | null = null;
	let lastCompleted: Hunk | null = null;
	let prevOldEnd = 0;
	let sawDiffGit = false;
	let oldHeader: { path: string | null; isAbsolute: boolean } | undefined;
	let newHeader: { path: string | null; isAbsolute: boolean } | undefined;

	for (let i = 0; i < diffLines.length; i++) {
		const line = diffLines[i]!;
		if (cur !== null) {
			if (/^diff --git\s+/.test(line)) return null;
			if (/^---\s+(?:a\/|\/dev\/null)/.test(line) && /^\+\+\+\s+(?:b\/|\/dev\/null)/.test(diffLines[i + 1] ?? "")) {
				return null;
			}
			if (/^@@\s+-\d+/.test(line)) return null;
			if (/^\\ No newline at end of file/i.test(line)) {
				const prevLine = cur.lines.at(-1);
				if (prevLine) {
					if (prevLine[0] === "-" || prevLine[0] === " ") cur.noNewlineAfterOld = true;
					if (prevLine[0] === "+" || prevLine[0] === " ") cur.noNewlineAfterNew = true;
				}
				continue;
			}
			if (line.startsWith(" ") || line === "") {
				if (cur.seenOld >= cur.oldCount || cur.seenNew >= cur.newCount) return null;
				cur.lines.push(line === "" ? " " : line);
				cur.seenOld++;
				cur.seenNew++;
			} else if (line.startsWith("-")) {
				if (cur.seenOld >= cur.oldCount) return null;
				cur.lines.push(line);
				cur.seenOld++;
			} else if (line.startsWith("+")) {
				if (cur.seenNew >= cur.newCount) return null;
				cur.lines.push(line);
				cur.seenNew++;
			} else {
				return null;
			}
			if (cur.seenOld === cur.oldCount && cur.seenNew === cur.newCount) {
				lastCompleted = cur;
				cur = null;
			}
			continue;
		}

		const h = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(?:.*)?$/.exec(line);
		if (h) {
			const oldStart = Number(h[1]);
			const oldCount = h[2] !== undefined ? Number(h[2]) : 1;
			const newStart = Number(h[3]);
			const newCount = h[4] !== undefined ? Number(h[4]) : 1;
			if (oldCount === 0 && newCount === 0) return null;
			if (hunks.length > 0 && (oldCount > 0 ? oldStart < prevOldEnd : oldStart < prevOldEnd - 1)) return null;
			prevOldEnd = oldCount > 0 ? oldStart + oldCount : oldStart + 1;
			cur = {
				oldStart,
				oldCount,
				newStart,
				newCount,
				lines: [],
				seenOld: 0,
				seenNew: 0,
				noNewlineAfterOld: false,
				noNewlineAfterNew: false,
			};
			hunks.push(cur);
			lastCompleted = null;
			continue;
		}

		if (/^\\ No newline at end of file/i.test(line)) {
			if (!lastCompleted) return null;
			const prevLine = lastCompleted.lines.at(-1);
			if (prevLine) {
				if (prevLine[0] === "-" || prevLine[0] === " ") lastCompleted.noNewlineAfterOld = true;
				if (prevLine[0] === "+" || prevLine[0] === " ") lastCompleted.noNewlineAfterNew = true;
			}
			continue;
		}

		if (line === "") continue;

		// Only file headers before the first hunk are permitted; any headers or trailing diff lines after a hunk reject multi-file/malformed diffs.
		if (hunks.length > 0) return null;

		if (/^diff --git\s+/.test(line)) {
			if (sawDiffGit || oldHeader !== undefined || newHeader !== undefined) return null;
			sawDiffGit = true;
			continue;
		}
		if (/^(?:index |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to )/.test(line)) {
			continue;
		}
		const oldM = /^---\s+(.+)$/.exec(line);
		if (oldM) {
			if (oldHeader !== undefined) return null;
			const parsed = parseDiffHeaderPath(oldM[1]!, "a/");
			if (!parsed.ok) return null;
			oldHeader = { path: parsed.path, isAbsolute: parsed.isAbsolute };
			continue;
		}
		const newM = /^\+\+\+\s+(.+)$/.exec(line);
		if (newM) {
			if (newHeader !== undefined) return null;
			const parsed = parseDiffHeaderPath(newM[1]!, "b/");
			if (!parsed.ok) return null;
			newHeader = { path: parsed.path, isAbsolute: parsed.isAbsolute };
			continue;
		}
		return null;
	}

	if (cur !== null || !hunks.length) return null;

	const targets = [targetPath, ...extraTargetPaths].filter((p): p is string => typeof p === "string" && p.trim().length > 0);
	for (const hdr of [oldHeader, newHeader]) {
		if (!hdr?.path) continue;
		if (hdr.isAbsolute && !targets.length) return null;
		if (targets.length && !targets.some((t) => diffHeaderMatchesTarget({ path: hdr.path!, isAbsolute: hdr.isAbsolute }, t))) {
			return null;
		}
	}
	if (oldHeader?.path && newHeader?.path && !targets.length) {
		const samePair =
			diffHeaderMatchesTarget({ path: oldHeader.path, isAbsolute: oldHeader.isAbsolute }, newHeader.path) ||
			diffHeaderMatchesTarget({ path: newHeader.path, isAbsolute: newHeader.isAbsolute }, oldHeader.path);
		if (!samePair) return null;
	}

	const result = [...origLines];
	let delta = 0;
	let minPos = 0;
	let lastHunkTouchedEnd = origLines.length === 0;
	for (const hunk of hunks) {
		const expectedOld = hunk.lines.filter((l) => l[0] === " " || l[0] === "-").map((l) => l.slice(1));
		const nextNew = hunk.lines.filter((l) => l[0] === " " || l[0] === "+").map((l) => l.slice(1));
		if (hunk.oldCount === 0) {
			if (hunk.oldStart === 0 && original.length > 0) return null;
			const pos = (hunk.oldStart === 0 ? 0 : hunk.oldStart) + delta;
			if (pos < minPos || pos > result.length) return null;
			lastHunkTouchedEnd = pos === result.length;
			result.splice(pos, 0, ...nextNew);
			delta += nextNew.length;
			minPos = pos + nextNew.length;
			continue;
		}
		if (hunk.oldStart === 0) return null;
		const at = hunk.oldStart - 1 + delta;
		const matchesAt = (pos: number) =>
			pos >= minPos &&
			pos + expectedOld.length <= result.length &&
			expectedOld.every((line, idx) => result[pos + idx] === line);
		let pos = at;
		if (!matchesAt(pos)) {
			// Search within +/-15 lines for shifted hunk context without crossing earlier applied hunks.
			let found = -1;
			for (let off = 1; off <= 15; off++) {
				if (matchesAt(at - off)) {
					found = at - off;
					break;
				}
				if (matchesAt(at + off)) {
					found = at + off;
					break;
				}
			}
			if (found < 0) return null;
			pos = found;
		}
		lastHunkTouchedEnd = pos + expectedOld.length === result.length;
		result.splice(pos, expectedOld.length, ...nextNew);
		delta += pos - at + nextNew.length - expectedOld.length;
		minPos = pos + nextNew.length;
	}

	if (result.length === 0) return "";
	const lastHunk = hunks[hunks.length - 1]!;
	let finalTrailing: boolean;
	if (lastHunk.noNewlineAfterNew) {
		finalTrailing = false;
	} else if (origLines.length === 0) {
		finalTrailing = true;
	} else if (!hasTrailingNewline && lastHunkTouchedEnd && lastHunk.noNewlineAfterOld) {
		finalTrailing = true;
	} else {
		finalTrailing = hasTrailingNewline;
	}
	return result.join(eol) + (finalTrailing ? eol : "");
}
