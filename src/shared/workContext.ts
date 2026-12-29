import { isNamed } from "./callPath";
import { room, SMALL_BUDGET, SMALL_CONTEXT_CHARS, type ContextBudget } from "./contextBudget";
import { csvDelimiterForPath, parseCsv } from "./csv";
import { ticketsNamed } from "./filesSince";
import { frontMatter } from "./frontMatter";
import type { GitStatus } from "./gitStatus";
import { isFenceClose, matchFenceOpen, unclosedFenceIn } from "./markdownFences";
import { ticketsOfBranch } from "./menuBar";
import { byName } from "./nameOrder";
import { dirName, resolvePath } from "./paths";
import { summarizePlanForPrompt } from "./planSummary";
import { isCatalog, registryTitle, toneOf } from "./projectDocs";
import type { DocFile } from "./protocol";
import { keysIn, ticketColumn } from "./registryTickets";

// The work a question is about, for an agent that cannot read the folder
// (ADR 0012): the ticket, the tickets it is related to, what nobody has
// answered yet and what was already decided. Read from the documents' listing
// and their text, and kept short: a local model's context is small.

export type Work = {
	ticket: DocFile;
	/** Parent epic/ticket when `ticket.parent` resolves to a ticket in the folder. */
	parentEpic?: DocFile;
	/** Plans (`.plan.json`) and companion plan docs (`.plan.md`) tied to this ticket. */
	plans?: DocFile[];
	/** The specs written for it. */
	specs: DocFile[];
	/** The tickets it names, and those that name it, that are in the folder. */
	related: DocFile[];
	/** The other tickets of its epic: one that speaks of "DEMO-101 to DEMO-104" need not name each. */
	siblings?: DocFile[];
	/** Questions nobody has answered: for this ticket, for a ticket it is related to, or for no ticket. */
	open: DocFile[];
	/** Questions for this ticket that were answered. */
	answered: DocFile[];
	/** Decisions that stand: those made for this ticket first. A decision holds for the project, whichever ticket it was made for. */
	decisions: DocFile[];
	/** Optional project-wide schema docs for opt-in context injection. */
	schemas?: DocFile[];
	/** Registries with rows mentioning this ticket. */
	registries?: DocFile[];
	/** Project `STATE.md` document if present. */
	stateDoc?: DocFile;
};

export type WorkTextOptions = {
	specs?: boolean;
	plans?: boolean;
	includeSchema?: boolean;
	includeRegistries?: boolean;
	includeState?: boolean;
	/** Specific files from the ticket folder (`{ path, rel }`) whose full text should be attached. */
	ticketFiles?: { path: string; rel: string }[];
	/** How much the model it goes to takes; a small one when it is not said. */
	budget?: ContextBudget;
};

const same = (a: string | undefined, b: string | undefined) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const slashes = (path: string) => path.split("\\").join("/");

/** The most decisions sent with a ticket: the ones for it first. */
export const DECISIONS_SENT = 12;

/** What bears on a ticket, among the project's documents. Null when the ticket is not in the folder. */
export function workFor(files: readonly DocFile[], key: string): Work | null {
	const real = files.filter((file) => file.exists && !isCatalog(file));
	const tickets = real.filter((file) => file.group === "tickets");
	const ticket = tickets.find((file) => same(file.ticket, key));
	if (!ticket) return null;
	const parentEpic = ticket.parent ? tickets.find((file) => same(file.ticket, ticket.parent)) : undefined;
	const forIt = (file: DocFile) => Boolean(file.tickets?.some((named) => same(named, key)));
	const forNone = (file: DocFile) => !file.tickets?.length;
	const knowledge = (kind: string) => real.filter((file) => file.group === "knowledge" && file.kind === kind);
	const decided = knowledge("decisions").filter(
		(file) => toneOf(file.status) === "done" || (forIt(file) && toneOf(file.status) !== "off" && !/supersed/i.test(file.status ?? "")),
	);
	const allPlans = real.filter((file) => file.group === "plans");
	const planDocsByChart = new Map<string, DocFile>();
	for (const p of allPlans) {
		if (/\.plan\.md$/i.test(p.name)) planDocsByChart.set(slashes(p.path.replace(/\.plan\.md$/i, ".plan.json")).toLowerCase(), p);
	}
	const plans: DocFile[] = [];
	const seenPlans = new Set<string>();
	const addPlan = (file: DocFile) => {
		const k = slashes(file.path).toLowerCase();
		if (seenPlans.has(k)) return;
		seenPlans.add(k);
		plans.push(file);
	};
	for (const file of allPlans) {
		if (/\.plan\.md$/i.test(file.name)) continue;
		const pairedDoc = planDocsByChart.get(slashes(file.path).toLowerCase());
		const linked =
			forIt(file) ||
			Boolean(ticket.plans?.some((path) => pathMatchesRef(file.path, path, ticket.path))) ||
			Boolean(pairedDoc && (forIt(pairedDoc) || ticket.plans?.some((path) => pathMatchesRef(pairedDoc.path, path, ticket.path))));
		if (!linked) continue;
		addPlan(file);
		if (pairedDoc) addPlan(pairedDoc);
	}
	for (const file of allPlans) {
		if (!/\.plan\.md$/i.test(file.name)) continue;
		if (forIt(file) || ticket.plans?.some((path) => pathMatchesRef(file.path, path, ticket.path))) addPlan(file);
	}
	const related = tickets.filter(
		(file) =>
			file !== ticket &&
			(ticket.tickets?.some((named) => same(named, file.ticket)) ||
				forIt(file) ||
				same(file.parent, key) ||
				same(ticket.parent, file.ticket)),
	);
	const forRelated = (file: DocFile) => Boolean(file.tickets?.some((named) => related.some((other) => same(other.ticket, named))));
	const schemas = real.filter((file) => file.group === "schema");
	const registries = real.filter((file) => file.group === "registries" && forIt(file));
	const stateDoc = real.find((file) => file.group === "project" && /^state\.md$/i.test(file.name));
	return {
		ticket,
		parentEpic,
		plans,
		specs: real.filter((file) => file.group === "specs" && (forIt(file) || Boolean(ticket.specs?.some((path) => pathMatchesRef(file.path, path, ticket.path))))),
		related,
		siblings: ticket.parent ? tickets.filter((file) => file !== ticket && !related.includes(file) && same(file.parent, ticket.parent)) : [],
		open: knowledge("questions").filter((file) => toneOf(file.status) === "waiting" && (forIt(file) || forNone(file) || forRelated(file))),
		answered: knowledge("questions").filter((file) => toneOf(file.status) === "done" && forIt(file)),
		decisions: [...decided.filter(forIt), ...decided.filter((file) => !forIt(file))].slice(0, DECISIONS_SENT),
		schemas,
		registries,
		stateDoc,
	};
}

/**
 * The ticket a document is about: its own key when it is a ticket, the first
 * ticket it says it is for otherwise. With no such document, the one ticket
 * that is under way, when there is exactly one. "" when it cannot be told.
 */
export function ticketAtHand(files: readonly DocFile[], path?: string | null): string {
	const real = files.filter((file) => file.exists && !isCatalog(file));
	const here = path ? real.find((file) => slashes(file.path).toLowerCase() === slashes(path).toLowerCase()) : undefined;
	if (here?.group === "tickets" && here.ticket) return here.ticket;
	// A registry names the ticket of each row: it is not about the first of them.
	if (here?.tickets?.length && here.group !== "tickets" && here.group !== "registries") return here.tickets[0]!;
	const underWay = real.filter((file) => file.group === "tickets" && file.ticket && file.status && toneOf(file.status) === "active");
	return underWay.length === 1 ? underWay[0]!.ticket! : "";
}

/**
 * The first of the project's tickets a question names, "" when it names none. A key that is only digits is not
 * looked for: "155 minutes" would name ticket 155.
 */
export function ticketNamedIn(question: string, files: readonly DocFile[]): string {
	const tickets = new Map(files.filter((file) => file.exists && file.group === "tickets" && file.ticket && /\D/.test(file.ticket)).map((file) => [file.ticket!.toLowerCase(), file.ticket!]));
	for (const key of keysIn(question, new Set(tickets.keys()))) {
		const ticket = tickets.get(key.toLowerCase());
		if (ticket) return ticket;
	}
	return "";
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const RESERVED_METADATA_DIRS = new Set([".git", ".ssl-studio"]);

/**
 * True when a work-context file attachment is safe to include in a prompt:
 * rejects hidden dotfiles (`.env`, `.npmrc`, `.git/...`, `sub/.env.local`),
 * reserved metadata ancestors (`.git`, `.ssl-studio`), traversal segments (`..`),
 * ASCII control characters / NUL bytes, and absolute relative paths.
 */
export function isAllowedWorkAttachment(rel: string, path?: string): boolean {
	if (typeof rel !== "string") return false;
	if (CONTROL_CHAR_RE.test(rel)) return false;
	const trimmed = rel.trim();
	if (!trimmed) return false;
	const normRel = slashes(trimmed);
	if (normRel.startsWith("/") || /^[A-Za-z]:/.test(normRel)) return false;
	const relSegs = normRel.split("/").filter((s) => s.length > 0);
	if (!relSegs.length || relSegs.some((seg) => seg.startsWith("."))) return false;
	if (path !== undefined) {
		if (typeof path !== "string" || CONTROL_CHAR_RE.test(path) || !path.trim()) return false;
		const normPath = slashes(path.trim());
		const pathSegs = normPath.split("/").filter((s) => s.length > 0);
		if (!pathSegs.length) return false;
		if (pathSegs[pathSegs.length - 1]!.startsWith(".")) return false;
		if (pathSegs.some((seg) => seg === ".." || RESERVED_METADATA_DIRS.has(seg.toLowerCase()))) return false;
	}
	return true;
}

/** What is sent, in a few words: "DEMO-103, 1 spec, 1 related ticket, 1 open question, 2 decisions". */
export function workLabel(work: Work, options: WorkTextOptions = {}): string {
	const safeTicketFiles = (options.ticketFiles ?? []).filter((tf) => isAllowedWorkAttachment(tf.rel, tf.path));
	return [
		work.ticket.ticket ?? work.ticket.name,
		options.specs !== false && work.specs.length ? count(work.specs.length, "spec") : "",
		options.plans !== false && work.plans?.length ? count(work.plans.length, "plan") : "",
		work.related.length ? count(work.related.length, "related ticket") : "",
		work.open.length ? count(work.open.length, "open question") : "",
		work.answered.length ? count(work.answered.length, "answer") : "",
		work.decisions.length ? count(work.decisions.length, "decision") : "",
		options.includeSchema && work.schemas?.length ? "schema" : "",
		options.includeRegistries && work.registries?.length ? count(work.registries.length, "registry", "registries") : "",
		options.includeState && work.stateDoc ? "STATE.md" : "",
		safeTicketFiles.length ? count(safeTicketFiles.length, "ticket file") : "",
	]
		.filter(Boolean)
		.join(", ");
}

/** The longest a ticket's own words are sent, and a spec's, in characters. */
export const TICKET_CHARS = 3000;
export const SPEC_CHARS = 3000;
const ANSWER_CHARS = 400;
const MAX_DONE_LINES = 12;
const MAX_SIBLINGS = 12;
const EXTRA_FILE_CHARS = 3500;
/** The most of the whole work, for a small model; a larger one is given more (`contextBudget`, ADR 0073). */
export const MAX_WORK_PROMPT_CHARS = SMALL_CONTEXT_CHARS;

export function cut(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const spaceAt = text.lastIndexOf(" ", limit);
	// Never let lastIndexOf return -1 (spaceless minified JSON/XML/HL7) and slice(0, -1) the entire file!
	const end = spaceAt > limit * 0.5 ? spaceAt : limit;
	const head = text.slice(0, end);
	const open = unclosedFenceIn(head);
	return open ? `${head} … (cut short)\n${open.ch.repeat(open.len)}` : `${head} … (cut short)`;
}
/** A document's own words: without its front matter and its first heading, which the line above it already says. */
const body = (text: string) => frontMatter(text).body.replace(/^\s*#\s+.*\r?\n/, "").trim();
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One section of a document, by its heading: "Answer". Tracks CommonMark code fences so `# comment` lines inside fences never start or truncate a section. */
export function extractSection(text: string, heading: string): string {
	const headingRe = new RegExp(`^#{1,6}\\s+${escapeRegExp(heading)}\\s*$`, "i");
	const anyHeadingRe = /^#{1,6}\s/;
	const lines = text.split(/\r?\n/);
	let fence: { ch: "`" | "~"; len: number } | null = null;
	let collecting = false;
	const out: string[] = [];

	for (const current of lines) {
		if (!fence) {
			const open = matchFenceOpen(current);
			if (open) {
				fence = open;
				if (collecting) out.push(current);
				continue;
			}
			if (!collecting) {
				if (headingRe.test(current)) collecting = true;
			} else {
				if (anyHeadingRe.test(current)) break;
				out.push(current);
			}
		} else {
			if (isFenceClose(current, fence)) {
				fence = null;
			}
			if (collecting) out.push(current);
		}
	}
	return out.join("\n").trim();
}
const section = extractSection;
const line = (file: DocFile) => `- ${file.ticket && !file.title?.startsWith(file.ticket) ? `${file.ticket}: ` : ""}${file.title || file.name}${file.status ? ` (${file.status})` : ""}${file.summary ? `. ${file.summary}` : ""}`;

/**
 * The work as text for a prompt. `read` gives a file's text, or null when it
 * cannot be read: the document is then said by its title alone. The specs are
 * left out for an agent that is about to write one. High-signal constraints
 * (open questions, answered questions, decisions) appear before long spec/plan
 * bodies so MAX_WORK_PROMPT_CHARS truncation never drops them first.
 */
export async function workText(work: Work, readFile: (path: string) => Promise<string | null>, options: WorkTextOptions = {}): Promise<string> {
	// A prompt has plain line ends, whichever the files are written with.
	const read = async (path: string) => (await readFile(path))?.replace(/\r\n/g, "\n") ?? null;
	const budget = options.budget ?? SMALL_BUDGET;
	const fit = (text: string, limit: number) => cut(text, room(limit, budget));
	const parts: string[] = ["THE WORK THIS IS FOR, from the project's own documents:"];
	const ticket = work.ticket;
	parts.push(`TICKET ${ticket.ticket}: ${ticket.title || ticket.name}${ticket.status ? ` (${ticket.status})` : ""}`);
	const asked = await read(ticket.path);
	if (asked !== null && body(asked)) parts.push(fit(body(asked), TICKET_CHARS));
	if (work.parentEpic) {
		const epicBody = await read(work.parentEpic.path);
		parts.push(
			"",
			`PARENT EPIC ${work.parentEpic.ticket}: ${work.parentEpic.title || work.parentEpic.name}${work.parentEpic.status ? ` (${work.parentEpic.status})` : ""}`,
			...(epicBody !== null && body(epicBody) ? [fit(body(epicBody), 1200)] : []),
		);
	}
	// What each of them has to do goes along where there is room: a handover or a test is written from those lines.
	const roomy = budget.scale > SMALL_BUDGET.scale;
	const others = async (files: readonly DocFile[]) =>
		(
			await Promise.all(
				files.map(async (file) => {
					const text = roomy && file !== work.parentEpic ? await read(file.path) : null;
					const done = text === null ? "" : section(text, "What done looks like");
					return done ? [line(file), ...done.split("\n").filter((l) => l.trim()).slice(0, MAX_DONE_LINES).map((l) => `  ${l}`)] : [line(file)];
				}),
			)
		).flat();
	if (work.related.length) parts.push("", "RELATED TICKETS:", ...(await others(work.related)));
	if (roomy && work.siblings?.length) parts.push("", "OTHER TICKETS OF THE EPIC:", ...(await others(work.siblings.slice(0, MAX_SIBLINGS))));
	if (work.open.length) parts.push("", "QUESTIONS NOBODY HAS ANSWERED YET (do not guess the answer; say what depends on it):", ...work.open.map(line));
	if (work.answered.length) {
		parts.push("", "QUESTIONS THAT WERE ANSWERED:");
		for (const question of work.answered) {
			const text = await read(question.path);
			const answer = text === null ? "" : section(text, "Answer");
			parts.push(`- ${question.title || question.name}${answer ? ` Answer: ${fit(answer.replace(/\s+/g, " "), ANSWER_CHARS)}` : ""}`);
		}
	}
	if (work.decisions.length) {
		parts.push("", "DECISIONS ALREADY MADE (keep to them):");
		for (const dec of work.decisions) {
			const text = await read(dec.path);
			const decBody = text === null ? "" : section(text, "Decision");
			if (decBody) {
				parts.push(`- ${dec.title || dec.name}${dec.status ? ` (${dec.status})` : ""}. ${fit(decBody.replace(/\s+/g, " "), ANSWER_CHARS)}`);
			} else {
				parts.push(line(dec));
			}
		}
	}
	if (options.specs !== false) {
		for (const spec of work.specs) {
			const text = await read(spec.path);
			parts.push("", `SPEC ${spec.title || spec.name}${spec.status ? ` (${spec.status})` : ""}:`, text !== null && body(text) ? fit(body(text), SPEC_CHARS) : "(it could not be read)");
		}
	}
	if (options.plans !== false && work.plans?.length) {
		const planSummaries: string[] = [];
		const planDocSections: string[] = [];
		for (const planItem of work.plans.slice(0, 6)) {
			const raw = await read(planItem.path);
			if (/\.plan\.md$/i.test(planItem.name)) {
				planDocSections.push(
					"",
					`PLAN DOC ${planItem.title || planItem.name}${planItem.status ? ` (${planItem.status})` : ""}:`,
					raw !== null && body(raw) ? fit(body(raw), SPEC_CHARS) : "(it could not be read)",
				);
				continue;
			}
			const summary = raw ? summarizePlanForPrompt(raw) : null;
			if (summary) {
				planSummaries.push(`- PLAN ${planItem.title || planItem.name}:\n  ${summary.replace(/\n/g, "\n  ")}`);
			} else {
				planSummaries.push(line(planItem));
			}
		}
		if (planSummaries.length) parts.push("", "PLANS:", ...planSummaries);
		if (planDocSections.length) parts.push(...planDocSections);
	}
	if (options.includeState && work.stateDoc) {
		const st = await read(work.stateDoc.path);
		if (st !== null && body(st)) parts.push("", "PROJECT STATE (STATE.md):", fit(body(st), 1500));
	}
	if (options.includeSchema && work.schemas?.length) {
		const shown = work.schemas.slice(0, 25);
		const extraSchemas = work.schemas.length - shown.length;
		parts.push(
			"",
			"PROJECT SCHEMA (summary):",
			...shown.map(line),
			...(extraSchemas > 0 ? [`- … and ${extraSchemas} more schema docs`] : []),
		);
	}
	if (options.includeRegistries && work.registries?.length && ticket.ticket) {
		const ticketLower = ticket.ticket.toLowerCase();
		const knownSet = new Set([ticketLower]);
		for (const reg of work.registries) {
			const csvText = await read(reg.path);
			if (!csvText) continue;
			const parsed = parseCsv(csvText, { prefer: csvDelimiterForPath(reg.path) });
			const tCol = ticketColumn(parsed);
			if (tCol < 0) continue;
			const matched = parsed.rows.filter((cells) =>
				keysIn(cells[tCol]?.text ?? "", knownSet).some((k) => k.toLowerCase() === ticketLower),
			);
			if (!matched.length) continue;
			const headers = parsed.header.map((c) => c.text.trim());
			parts.push(
				"",
				`REGISTRY ${registryTitle(reg.name)} (rows for ${ticket.ticket}):`,
				headers.join(" | "),
				...matched.slice(0, 15).map((r) => headers.map((_, i) => (r[i]?.text ?? "").replace(/\s+/g, " ")).join(" | ")),
				...(matched.length > 15 ? [`… and ${matched.length - 15} more rows`] : []),
			);
		}
	}
	if (options.ticketFiles?.length) {
		for (const tf of options.ticketFiles) {
			if (!isAllowedWorkAttachment(tf.rel, tf.path)) continue;
			const content = await read(tf.path);
			if (content !== null) {
				parts.push("", `ATTACHED TICKET FILE ${tf.rel}:`, fit(content, EXTRA_FILE_CHARS));
			}
		}
	}
	if (ticket.ticketFiles?.length) {
		const safeFiles = ticket.ticketFiles.filter((f) => isAllowedWorkAttachment(f.rel, f.path));
		if (safeFiles.length) {
			const dropped = ticket.ticketFiles.length - safeFiles.length;
			const shown = safeFiles.slice(0, 25);
			const total = Math.max(safeFiles.length, (ticket.ticketFileCount ?? ticket.ticketFiles.length) - dropped);
			const more = Math.max(0, total - shown.length);
			parts.push(
				"",
				"TICKET FOLDER FILES (reference docs, code samples, and fixtures kept beside this ticket):",
				...shown.map((f) => `- ${f.rel}`),
				...(more > 0 ? [`- … and ${more} more`] : []),
			);
		}
	}
	const assembled = parts.join("\n");
	return cut(assembled, budget.total);
}

/** Explains how a document or related ticket is associated with a ticket. */
export type WorkLink = {
	/** Short inline label shown on the ticket page (e.g. `ticket specs:`, `plan "ticket": "DEMO-101"`). */
	reason: string;
	/** Plain-English hover explanation showing the exact file/field so the pattern can be replicated. */
	detail: string;
};

/** One document linked to a ticket, paired with how it got associated. */
export type WorkItem = { file: DocFile; reason: string; detail: string };

/** One kind of thing tied to a ticket, with the documents of that kind. */
export type WorkGroup = {
	kind: "plan" | "spec" | "subticket" | "ticket" | "question" | "answer" | "decision" | "reference" | "schema" | "registry" | "test";
	name: string;
	files: DocFile[];
	items: WorkItem[];
};

/**
 * True when `filePath` matches a document reference `ref`. Relative `./` or `../`
 * refs are resolved against `dirName(fromPath)` when `fromPath` is provided.
 */
export function pathMatchesRef(filePath: string, ref: string, fromPath?: string): boolean {
	const full = slashes(filePath).toLowerCase();
	const raw = slashes(ref).split(/[?#]/)[0]!.trim();
	if (!raw) return false;
	if (fromPath && /^\.{1,2}\//.test(raw)) {
		const resolved = slashes(resolvePath(dirName(fromPath), raw)).toLowerCase();
		return full === resolved;
	}
	const clean = raw.replace(/^\.?\/+/, "").toLowerCase();
	return full === clean || full.endsWith(`/${clean}`);
}

/** Explains how `file` is associated with `ticket`, directly from the project's document metadata. */
export function workLinkOf(ticket: DocFile, file: DocFile, kind: WorkGroup["kind"]): WorkLink {
	const key = ticket.ticket ?? ticket.name;
	if (kind === "plan") {
		const isPlanDoc = /\.plan\.md$/i.test(file.name);
		if (isPlanDoc) {
			const inTicketPlans = Boolean(ticket.plans?.some((ref) => pathMatchesRef(file.path, ref, ticket.path)));
			const own = file.ownTickets ?? (file.pairedPlan ? [] : (file.tickets ?? []));
			const inDocFm = own.some((named) => same(named, key));
			const reasons: string[] = [];
			const details: string[] = [];
			if (file.pairedPlan) {
				const planStem = file.pairedPlan.name.replace(/\.plan\.json$/i, "");
				reasons.push(`plan doc for ${planStem}`);
				details.push(`Companion .plan.md beside ${file.pairedPlan.name}`);
			}
			if (inTicketPlans) {
				reasons.push("ticket plans:");
				details.push(`Listed under plans: in ${ticket.name}'s YAML frontmatter`);
			}
			if (inDocFm) {
				reasons.push(`ticket: ${key}`);
				details.push(`Declares ticket: ${key} in ${file.name}'s YAML frontmatter`);
			}
			if (!reasons.length) {
				reasons.push("plan doc");
				details.push(`Companion plan doc for ${key}`);
			}
			return { reason: reasons.join(" · "), detail: `${details.join("; ")}.` };
		}
		const inPlanJson = Boolean(file.tickets?.some((named) => same(named, key)));
		const inTicketPlans = Boolean(ticket.plans?.some((ref) => pathMatchesRef(file.path, ref, ticket.path)));
		if (inPlanJson && inTicketPlans) {
			return {
				reason: `plan "ticket" · ticket plans:`,
				detail: `Linked both by "ticket": "${key}" inside ${file.name} and by plans: in ${ticket.name}.`,
			};
		}
		if (inTicketPlans) {
			return {
				reason: "ticket plans:",
				detail: `Listed under plans: in ${ticket.name}'s YAML frontmatter.`,
			};
		}
		return {
			reason: `plan "ticket": "${key}"`,
			detail: `Linked by "ticket": "${key}" inside ${file.name} (editable in the Plan panel's Ticket field, or via plans: on this ticket).`,
		};
	}

	if (kind === "spec") {
		const inTicketSpecs = Boolean(ticket.specs?.some((ref) => pathMatchesRef(file.path, ref, ticket.path)));
		const own = file.ownTickets ?? file.tickets ?? [];
		const inSpecFm = own.some((named) => same(named, key));
		const reasons: string[] = [];
		const details: string[] = [];
		if (inTicketSpecs) {
			reasons.push("ticket specs:");
			details.push(`Listed under specs: in ${ticket.name}'s YAML frontmatter`);
		}
		if (inSpecFm) {
			reasons.push(`spec ticket: ${key}`);
			details.push(`Declares ticket: ${key} in ${file.name}'s YAML frontmatter`);
		}
		if (!reasons.length) {
			reasons.push(`ticket: ${key}`);
			details.push(`Associated with ${key}.`);
		}
		return { reason: reasons.join(" · "), detail: `${details.join("; ")}.` };
	}

	if (kind === "ticket" || kind === "subticket") {
		const otherKey = file.ticket ?? file.name;
		if (same(file.parent, key)) {
			return {
				reason: `sub-ticket (parent: ${key})`,
				detail: `${otherKey} declares parent: ${key} in its frontmatter, nesting it under ${key} in the Work list.`,
			};
		}
		if (same(ticket.parent, otherKey)) {
			return {
				reason: `parent ticket`,
				detail: `${key} declares parent: ${otherKey} in its frontmatter.`,
			};
		}
		const thisNamesOther = Boolean(ticket.tickets?.some((named) => same(named, otherKey)));
		const otherNamesThis = Boolean(file.tickets?.some((named) => same(named, key)));
		// Which of the two has to wait is what one looks for here, whichever of them says it.
		const names = (keys: readonly string[] | undefined, one: string) => Boolean(keys?.some((named) => same(named, one)));
		const waits = names(ticket.blockedBy, otherKey) || names(file.blocks, key);
		const holdsUp = names(ticket.blocks, otherKey) || names(file.blockedBy, key);
		if (waits !== holdsUp) {
			return waits
				? { reason: `blocks ${key}`, detail: `${key} waits for ${otherKey}, by the blocks: or blocked-by: of ${names(ticket.blockedBy, otherKey) ? key : otherKey}.` }
				: { reason: `waits for ${key}`, detail: `${otherKey} waits for ${key}, by the blocks: or blocked-by: of ${names(ticket.blocks, otherKey) ? key : otherKey}.` };
		}
		if (thisNamesOther && otherNamesThis) {
			return {
				reason: "related",
				detail: `${key} and ${otherKey} both name each other in their frontmatter.`,
			};
		}
		if (thisNamesOther) {
			return {
				reason: "related",
				detail: `${key} names ${otherKey} as related.`,
			};
		}
		return {
			reason: "related",
			detail: `${otherKey} names ${key} as related.`,
		};
	}

	if (kind === "registry") {
		return {
			reason: "Ticket column",
			detail: `Rows in ${file.name} list ${key} in their Ticket column.`,
		};
	}

	if (kind === "test") {
		const cases = file.planTests?.length;
		return {
			reason: cases ? `test (${cases} ${cases === 1 ? "case" : "cases"})` : "test script",
			detail: cases
				? `${file.name} covers ${cases} business test ${cases === 1 ? "case" : "cases"} for ${key}.`
				: `${file.name} is linked as a test script for ${key}.`,
		};
	}

	return {
		reason: `doc ticket: ${key}`,
		detail: `${file.name} declares ticket: ${key} (or tickets: [${key}, ...]) in its YAML frontmatter.`,
	};
}

function inferWorkspaceRoot(files: readonly DocFile[], anchor: DocFile): string {
	const proj = files.find((f) => f.group === "project" && /^(?:readme\.md|agents\.md)$/i.test(f.name));
	if (proj) {
		const p = slashes(proj.path);
		const suffix = `/${slashes(proj.name)}`;
		if (p.toLowerCase().endsWith(suffix.toLowerCase())) return p.slice(0, p.length - suffix.length);
	}
	const anchorPath = slashes(anchor.path);
	const anchorName = slashes(anchor.name);
	if (anchor.group === "plans") {
		const idx = anchorPath.toLowerCase().lastIndexOf(`/${anchorName.toLowerCase()}`);
		if (idx > 0) {
			const parent = anchorPath.slice(0, idx);
			const slash = parent.lastIndexOf("/");
			return slash > 0 ? parent.slice(0, slash) : parent;
		}
	}
	const ticketsIdx = anchorPath.toLowerCase().lastIndexOf(`/docs/tickets/${anchorName.toLowerCase()}`);
	if (ticketsIdx > 0) return anchorPath.slice(0, ticketsIdx);
	const plainIdx = anchorPath.toLowerCase().lastIndexOf(`/${anchorName.toLowerCase()}`);
	if (plainIdx > 0) {
		const parent = anchorPath.slice(0, plainIdx);
		const grand = parent.lastIndexOf("/");
		return grand > 0 ? parent.slice(0, grand) : parent;
	}
	return "";
}

function resolveRefPath(root: string, ref: string, fromPath?: string): string {
	const raw = slashes(ref).trim();
	if (!raw) return "";
	if (fromPath && /^\.{1,2}\//.test(raw)) return slashes(resolvePath(dirName(fromPath), raw));
	const clean = raw.replace(/^\.\//, "");
	if (clean.startsWith("/") || /^[A-Za-z]:\//.test(clean)) return clean;
	return root ? `${root.replace(/\/+$/, "")}/${clean.replace(/^\/+/, "")}` : clean;
}

/**
 * Everything in the folder that is tied to a ticket, for the ticket's own
 * page: the plans drawn for it, the specs written for it, the tickets around
 * it, what is asked and not yet known, what was answered, and what was
 * decided for it. A decision made for another ticket still stands, and is
 * sent to an agent, but is not this ticket's work: it is not listed here.
 * Groups with nothing in them are left out.
 */
export function ticketWork(files: readonly DocFile[], key: string): WorkGroup[] {
	const work = workFor(files, key);
	if (!work) return [];
	const real = files.filter((file) => file.exists && !isCatalog(file));
	const forIt = (file: DocFile) => Boolean(file.tickets?.some((named) => same(named, key)));
	const plans = work.plans ?? [];
	const subtickets = work.related.filter((file) => same(file.parent, key));
	const related = work.related.filter((file) => !same(file.parent, key));
	// UI lists EVERY decision, question, reference note, and schema linked to this ticket
	// (no `done`-only filter or LLM 12-item budget cap that would hide `proposed` ADRs or active questions).
	const allQuestions = real.filter((file) => file.group === "knowledge" && file.kind === "questions" && forIt(file));
	const answered = allQuestions.filter((file) => toneOf(file.status) === "done");
	const openQuestions = allQuestions.filter((file) => toneOf(file.status) !== "done" && toneOf(file.status) !== "off");
	const decisions = real.filter((file) => file.group === "knowledge" && file.kind === "decisions" && forIt(file));
	const references = real.filter(
		(file) => file.group === "knowledge" && file.kind !== "decisions" && file.kind !== "questions" && forIt(file),
	);
	const schemas = real.filter((file) => file.group === "schema" && forIt(file));

	// Linked test scripts (`plan.built.tests.script` / `testScripts`) and business test cases (`plan.tests`).
	const wsRoot = inferWorkspaceRoot(files, plans[0] ?? work.ticket);
	const testItems: WorkItem[] = [];
	const seenTests = new Set<string>();
	const addTestScript = (scriptRef: string, sourceDoc: DocFile) => {
		const rawClean = slashes(scriptRef).trim();
		const clean = rawClean.replace(/^\.\//, "");
		if (!clean) return;
		const resolved = resolveRefPath(wsRoot, rawClean, sourceDoc.path);
		const dedupKey = resolved.toLowerCase();
		if (seenTests.has(dedupKey)) return;
		seenTests.add(dedupKey);
		const existingDoc = real.find((d) => pathMatchesRef(d.path, rawClean, sourceDoc.path));
		const finalPath = existingDoc?.path ?? resolved;
		const base = clean.split("/").pop() || clean;
		const cases = sourceDoc.planTests?.length ?? 0;
		const synthetic: DocFile = existingDoc
			? { ...existingDoc, ...(sourceDoc.planTests?.length ? { planTests: sourceDoc.planTests } : {}) }
			: {
					path: finalPath,
					name: clean,
					title: base,
					group: "docs",
					exists: true,
					...(sourceDoc.planTests?.length ? { planTests: sourceDoc.planTests } : {}),
				};
		const sourceStem = sourceDoc.name.replace(/\.plan\.json$/i, "");
		const reason =
			sourceDoc.group === "plans"
				? cases
					? `plan test (${cases} ${cases === 1 ? "case" : "cases"})`
					: `plan test (${sourceStem})`
				: "test script";
		const casePreview = sourceDoc.planTests?.length
			? ` covering ${cases} ${cases === 1 ? "case" : "cases"}: ${sourceDoc.planTests
					.slice(0, 3)
					.map((c) => c.name)
					.join(", ")}`
			: "";
		testItems.push({
			file: synthetic,
			reason,
			detail: `Test script ${clean} linked from ${sourceDoc.name}${casePreview}.`,
		});
	};
	for (const src of [work.ticket, ...plans, ...work.specs]) {
		for (const script of src.testScripts ?? []) addTestScript(script, src);
	}
	for (const plan of plans) {
		if (plan.planTests?.length && !(plan.testScripts?.length)) {
			const k = `plan-tests:${slashes(plan.path).toLowerCase()}`;
			if (!seenTests.has(k)) {
				seenTests.add(k);
				const cases = plan.planTests.length;
				testItems.push({
					file: plan,
					reason: `${cases} test ${cases === 1 ? "case" : "cases"} in plan`,
					detail: `Business test cases in ${plan.name}: ${plan.planTests
						.slice(0, 4)
						.map((c) => c.name)
						.join(", ")}.`,
				});
			}
		}
	}

	const make = (kind: WorkGroup["kind"], name: string, groupFiles: DocFile[]): WorkGroup => ({
		kind,
		name,
		files: groupFiles,
		items: groupFiles.map((file) => ({ file, ...workLinkOf(work.ticket, file, kind) })),
	});
	const groups: WorkGroup[] = [
		make("plan", "Plans", plans),
		make("spec", "Specs", work.specs),
		make("subticket", "Sub-tickets", subtickets),
		make("ticket", "Related tickets", related),
		make("question", "Open questions", openQuestions),
		make("answer", "Answered", answered),
		make("decision", "Decisions", decisions),
		make("reference", "Notes & snippets", references),
		make("schema", "Schema", schemas),
		...(testItems.length ? [{ kind: "test" as const, name: "Tests", files: testItems.map((i) => i.file), items: testItems }] : []),
		// Linked CSV registries with rows mentioning this ticket in their Ticket column.
		make(
			"registry",
			"Registries",
			real.filter((file) => file.group === "registries" && forIt(file)),
		),
	];
	return groups.filter((group) => group.files.length);
}

/**
 * Cycle-safe BFS of every descendant ticket nested under `key` via `parent:`
 * (direct sub-tickets, grandchildren, etc.) so epic rollups, readiness gates,
 * and deployment manifests cover the entire hierarchy.
 */
export function descendantTickets(files: readonly DocFile[], key: string): DocFile[] {
	const rootKey = key.trim().toLowerCase();
	if (!rootKey) return [];
	const tickets = files.filter((f) => f.exists && !isCatalog(f) && f.group === "tickets" && f.ticket);
	const seen = new Set<string>([rootKey]);
	const queue = [rootKey];
	const out: DocFile[] = [];
	while (queue.length) {
		const cur = queue.shift()!;
		for (const t of tickets) {
			if (!t.parent || t.parent.toLowerCase() !== cur) continue;
			const k = t.ticket!.toLowerCase();
			if (seen.has(k)) continue;
			seen.add(k);
			out.push(t);
			queue.push(k);
		}
	}
	return out;
}

/** For a non-ticket document (spec, plan, decision, question), returns every ticket linked to it and why. */
export function docLinkedTickets(
	files: readonly DocFile[],
	docPath: string,
): { ticket: DocFile; key: string; reason: string; detail: string }[] {
	const clean = slashes(docPath).toLowerCase();
	const real = files.filter((file) => file.exists && !isCatalog(file));
	const tickets = real.filter((file) => file.group === "tickets" && file.ticket);
	const doc = real.find((file) => slashes(file.path).toLowerCase() === clean);
	if (!doc) {
		// Companion Markdown notes inside a ticket bundle folder link straight back to their ticket (ADR 0030).
		const owners: { ticket: DocFile; key: string; reason: string; detail: string }[] = [];
		for (const t of tickets) {
			if (!t.ticketFolder) continue;
			const folder = slashes(t.ticketFolder).toLowerCase().replace(/\/+$/, "");
			if (clean !== slashes(t.path).toLowerCase() && clean.startsWith(`${folder}/`)) {
				owners.push({
					ticket: t,
					key: t.ticket!,
					reason: "in ticket folder",
					detail: `Kept inside ${t.ticket!}'s ticket folder.`,
				});
			}
		}
		return owners;
	}
	if (doc.group === "tickets") return [];
	const kind: WorkGroup["kind"] | null =
		doc.group === "plans"
			? "plan"
			: doc.group === "specs"
				? "spec"
				: doc.group === "registries"
					? "registry"
					: doc.group === "schema"
						? "schema"
						: doc.group === "knowledge"
							? doc.kind === "decisions"
								? "decision"
								: doc.kind === "questions"
									? "question"
									: "reference"
							: null;
	if (!kind) return [];
	const pairedChart =
		kind === "plan" && /\.plan\.md$/i.test(doc.name)
			? real.find((f) => f.group === "plans" && slashes(f.path).toLowerCase() === slashes(doc.path.replace(/\.plan\.md$/i, ".plan.json")).toLowerCase())
			: undefined;
	const out: { ticket: DocFile; key: string; reason: string; detail: string }[] = [];
	for (const t of tickets) {
		const key = t.ticket!;
		const linked =
			kind === "spec"
				? Boolean(doc.tickets?.some((k) => same(k, key)) || t.specs?.some((ref) => pathMatchesRef(doc.path, ref, t.path)))
				: kind === "plan"
					? Boolean(
							doc.tickets?.some((k) => same(k, key)) ||
								t.plans?.some((ref) => pathMatchesRef(doc.path, ref, t.path)) ||
								(pairedChart &&
									(pairedChart.tickets?.some((k) => same(k, key)) ||
										t.plans?.some((ref) => pathMatchesRef(pairedChart.path, ref, t.path)))),
						)
					: Boolean(doc.tickets?.some((k) => same(k, key)));
		if (linked) {
			out.push({ ticket: t, key, ...workLinkOf(t, doc, kind) });
		}
	}
	return out;
}

// --- Unified Code <-> Plan <-> Spec <-> Ticket <-> Registry Traceability -----

export type GoverningDoc = {
	file: DocFile;
	reason: string;
	line?: number;
};

const stripExt = (p: string) => p.replace(/\.[^./\\]+$/, "");
const relFromRoot = (filePath: string, root?: string | null) => {
	const full = slashes(filePath).replace(/^\/+/, "");
	if (!root) return full;
	const top = slashes(root).replace(/^\/+/, "").replace(/\/+$/, "");
	return full.toLowerCase().startsWith(`${top.toLowerCase()}/`) ? full.slice(top.length + 1) : full;
};

/** The names of a file that a reference is compared with. The last file's are kept: one is compared with every reference of the project in a row. */
function asCompared(filePath: string, root?: string | null, displayPath?: string | null) {
	if (compared?.filePath === filePath && compared.root === root && compared.displayPath === displayPath) return compared;
	const rel = relFromRoot(filePath, root).toLowerCase();
	const disp = displayPath ? slashes(displayPath).trim().replace(/^\/+/, "").toLowerCase() : "";
	const base = rel.slice(rel.lastIndexOf("/") + 1);
	return (compared = { filePath, root, displayPath, full: slashes(filePath).toLowerCase(), rel, disp, base, stem: stripExt(base), relNoExt: stripExt(rel), dispNoExt: disp ? stripExt(disp) : "" });
}
let compared: ({ filePath: string; root?: string | null; displayPath?: string | null } & Record<"full" | "rel" | "disp" | "base" | "stem" | "relNoExt" | "dispNoExt", string>) | undefined;

/**
 * True when a workspace code/SQL file (`filePath`) matches a reference (`ref`) written as:
 * - workspace-relative path (`src/DueDates/SetSampleDueDates.ssl`),
 * - `/` path suffix (`DueDates/SetSampleDueDates.ssl`),
 * - STARLIMS dotted module name (`DueDates.DueDateConstants`, `DueDates.Holidays`), or
 * - bare script stem (`SetSampleDueDates`).
 */
export function codeMatchesRef(filePath: string, ref: string, root?: string | null, displayPath?: string | null): boolean {
	const clean = slashes(ref).trim().replace(/^\/+/, "").replace(/^\.\//, "").toLowerCase();
	if (!clean) return false;
	const { full, rel, disp, base, stem, relNoExt, dispNoExt } = asCompared(filePath, root, displayPath);
	if (
		rel === clean ||
		full === clean ||
		rel.endsWith(`/${clean}`) ||
		full.endsWith(`/${clean}`) ||
		(disp && (disp === clean || disp.endsWith(`/${clean}`)))
	) {
		return true;
	}

	// Extensionless slash path (e.g. `DueDates/WorkCalendar` -> `src/DueDates/WorkCalendar.ssl`,
	// or multi-root `SharedLib/src/Helpers` -> `<secondary>/src/Helpers.ssl`).
	if (clean.includes("/")) {
		if (relNoExt === clean || relNoExt.endsWith(`/${clean}`)) return true;
		if (dispNoExt && (dispNoExt === clean || dispNoExt.endsWith(`/${clean}`))) return true;
		// When the reference explicitly includes a folder path, NEVER fall back to bare basename matching across other folders.
		return false;
	}
	if (clean === base) return true;
	if (!clean.includes(".")) {
		return clean === stem;
	}
	// STARLIMS dotted module or 3-part procedure name (`DueDates.DueDateConstants`, `DueDates.DueDateSummary.Combine`).
	if (!/\.(ssl|srvscr|ds|sql|ddl|pks|pkb|xfd|xml|hl7|astm|md|markdown|json|csv|tsv|tab|ya?ml|toml|txt|html?|css|tsx?|jsx?)$/i.test(clean)) {
		if (isNamed(relNoExt, clean)) return true;
		// `Category.Script.Procedure`: without the procedure it is the script.
		if (clean.split(".").filter(Boolean).length >= 3 && isNamed(relNoExt, clean.slice(0, clean.lastIndexOf(".")))) return true;
	}
	return false;
}

const GOV_RANK: Record<string, number> = {
	plans: 0,
	specs: 1,
	tickets: 2,
	knowledge: 3,
	schema: 4,
	docs: 5,
	registries: 6,
	project: 7,
};

/**
 * Unified reverse-traceability lookup: returns every governing Plan, Spec, Ticket,
 * Decision/Question, Schema doc, and CSV Registry that covers `filePath` (an SSL script,
 * Data Source, SQL DDL, or any workspace file). Demotes/hides `INDEX.md` catalogs when
 * real governing documents exist.
 */
export function docsGoverningFile(
	files: readonly DocFile[],
	filePath: string,
	root?: string | null,
	incomingLinks: readonly { path: string; line?: number }[] = [],
	displayPath?: string | null,
): GoverningDoc[] {
	if (!filePath) return [];
	const targetCanon = slashes(filePath).toLowerCase();
	const existing = files.filter((f) => f.exists);
	const byPath = new Map(existing.map((f) => [slashes(f.path).toLowerCase(), f]));
	const tickets = existing.filter((f) => f.group === "tickets" && !isCatalog(f) && f.ticket);

	const hits = new Map<string, GoverningDoc>();
	const add = (file: DocFile, reason: string, line?: number) => {
		const key = slashes(file.path).toLowerCase();
		if (key === targetCanon) return;
		const prev = hits.get(key);
		if (!prev) {
			hits.set(key, { file, reason, ...(line ? { line } : {}) });
		} else if (!prev.line && line) {
			prev.line = line;
		}
	};

	// 1. Direct code/SQL references (`plan.targets`, `built.units`, Markdown links/backticks, `source:`, CSV registries).
	const matchedPlans: DocFile[] = [];
	const matchedSpecs: DocFile[] = [];
	const matchedRegistries: DocFile[] = [];
	for (const file of existing) {
		if (slashes(file.path).toLowerCase() === targetCanon) continue;
		if (file.source && (pathMatchesRef(filePath, file.source, file.path) || codeMatchesRef(filePath, file.source, root, displayPath))) {
			add(file, file.group === "schema" ? "schema source:" : "source:");
			continue;
		}
		if (file.codeRefs?.some((ref) => codeMatchesRef(filePath, ref, root, displayPath))) {
			const reason =
				file.group === "plans"
					? "plan target"
					: file.group === "registries"
						? "registry entry"
						: file.group === "specs"
							? "spec reference"
							: "mentions script";
			add(file, reason);
			if (file.group === "plans") matchedPlans.push(file);
			if (file.group === "specs") matchedSpecs.push(file);
			if (file.group === "registries") matchedRegistries.push(file);
		}
		if (file.namesScripts?.some((ref) => codeMatchesRef(filePath, ref, root, displayPath))) add(file, "names the script");
		if (file.testScripts?.some((ref) => codeMatchesRef(filePath, ref, root, displayPath))) {
			add(file, file.group === "plans" ? "plan test script" : "test script");
			if (file.group === "plans" && !matchedPlans.includes(file)) matchedPlans.push(file);
			if (file.group === "specs" && !matchedSpecs.includes(file)) matchedSpecs.push(file);
		}
		if (file.group === "tickets" && file.ticketFolder) {
			const folder = slashes(file.ticketFolder).toLowerCase().replace(/\/+$/, "");
			if (targetCanon.startsWith(`${folder}/`)) {
				add(file, "ticket folder");
			}
		}
	}

	// 2. Direct incoming Markdown links (`backend.linksTo(filePath)`).
	for (const link of incomingLinks) {
		const doc = byPath.get(slashes(link.path).toLowerCase());
		if (!doc) continue;
		add(doc, "links here", link.line);
		if (doc.group === "plans" && !matchedPlans.includes(doc)) matchedPlans.push(doc);
		if (doc.group === "specs" && !matchedSpecs.includes(doc)) matchedSpecs.push(doc);
	}

	// 3. Transitive links: matched plans <-> paired plan docs & owning tickets; matched specs & registries -> owning tickets.
	const linkedTicketKeys = new Set<string>();
	for (const plan of [...matchedPlans]) {
		for (const k of plan.tickets ?? []) linkedTicketKeys.add(k.toLowerCase());
		if (/\.plan\.json$/i.test(plan.name)) {
			const planDocPath = plan.path.replace(/\.plan\.json$/i, ".plan.md").toLowerCase();
			const pairedDoc = byPath.get(slashes(planDocPath));
			if (pairedDoc) {
				add(pairedDoc, "plan doc");
				for (const k of pairedDoc.tickets ?? []) linkedTicketKeys.add(k.toLowerCase());
				if (!matchedPlans.includes(pairedDoc)) matchedPlans.push(pairedDoc);
			}
		} else if (/\.plan\.md$/i.test(plan.name)) {
			const chartPath = plan.path.replace(/\.plan\.md$/i, ".plan.json").toLowerCase();
			const pairedChart = byPath.get(slashes(chartPath));
			if (pairedChart) {
				add(pairedChart, "paired plan");
				for (const k of pairedChart.tickets ?? []) linkedTicketKeys.add(k.toLowerCase());
				if (!matchedPlans.includes(pairedChart)) matchedPlans.push(pairedChart);
			}
		}
		for (const t of tickets) {
			if (t.plans?.some((ref) => pathMatchesRef(plan.path, ref, t.path))) {
				linkedTicketKeys.add(t.ticket!.toLowerCase());
			}
		}
	}
	for (const plan of matchedPlans) {
		for (const t of tickets) {
			if (t.plans?.some((ref) => pathMatchesRef(plan.path, ref, t.path))) {
				linkedTicketKeys.add(t.ticket!.toLowerCase());
			}
		}
	}
	for (const spec of matchedSpecs) {
		for (const k of spec.tickets ?? []) linkedTicketKeys.add(k.toLowerCase());
		for (const t of tickets) {
			if (t.specs?.some((ref) => pathMatchesRef(spec.path, ref, t.path))) {
				linkedTicketKeys.add(t.ticket!.toLowerCase());
			}
		}
	}
	for (const reg of matchedRegistries) {
		if (!reg.ticketCodeRefs) continue;
		for (const [k, scripts] of Object.entries(reg.ticketCodeRefs)) {
			if (scripts.some((s) => codeMatchesRef(filePath, s, root, displayPath))) linkedTicketKeys.add(k.toLowerCase());
		}
	}
	for (const t of tickets) {
		if (linkedTicketKeys.has(t.ticket!.toLowerCase())) {
			add(t, "governing ticket");
		}
	}

	const all = [...hits.values()];
	const isManifestOnly = (item: GoverningDoc) =>
		item.file.group === "registries" && /^files\.(csv|tsv|tab)$/i.test(item.file.name);
	// Hide INDEX.md catalogs when real governing documents exist; also suppress bare `files.csv` manifest noise when it is the sole non-substantive hit.
	const substantive = all.filter((item) => !isCatalog(item.file) && !isManifestOnly(item));
	const nonCatalog = all.filter((item) => !isCatalog(item.file));
	const chosen = substantive.length ? substantive : nonCatalog.length && !nonCatalog.every(isManifestOnly) ? nonCatalog : [];
	return chosen.sort(
		(a, b) =>
			(GOV_RANK[a.file.group] ?? 9) - (GOV_RANK[b.file.group] ?? 9) ||
			byName(a.file.name, b.file.name),
	);
}

/** How a paper stands to a script it says something about, where a change of the script may make it untrue. */
const SAYS_WHAT_IT_DOES = new Set(["plan target", "plan doc", "paired plan", "spec reference", "source:", "schema source:"]);

/**
 * Of the papers that go with a script, those to look at when it changes: its plan, its spec, the description of its
 * table, and its ticket while that is open. A decision, a review or a row of a registry that only names the script was
 * written for its day, and is not among them (ADR 0108). A spec that writes "Lots.Due" and gives no path is that script's
 * own when its title or its file is called so too: any spec names some others that its script calls.
 */
export function docsToLookAt(files: readonly DocFile[], filePath: string, root?: string | null): GoverningDoc[] {
	/** "DueList", "due-list" and "Due list" have the same words. */
	const wordsOf = (text: string) => text.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	const script = wordsOf(slashes(filePath).split("/").at(-1)!.replace(/\.[^.]+$/, "")).join("");
	/** Whole words of the name make the script's: "Overdue letters" is not of Due. */
	const names = (words: readonly string[]) =>
		words.some((_, from) => {
			let so = "";
			for (let at = from; at < words.length && so.length < script.length; at++) so += words[at];
			return so === script;
		});
	const calledSo = (file: DocFile) => script !== "" && [file.title ?? "", slashes(file.name).split("/").at(-1)!].some((name) => names(wordsOf(name)));
	return docsGoverningFile(files, filePath, root).filter(({ file, reason }) => {
		const tone = toneOf(file.status);
		if (file.group === "tickets") return tone !== "done" && tone !== "off";
		return (SAYS_WHAT_IT_DOES.has(reason) || (reason === "names the script" && file.group === "specs" && calledSo(file))) && tone !== "off";
	});
}

/**
 * Returns every script/code reference tied to a ticket across its plans, specs,
 * ticket body, linked notes/decisions/questions, and CSV registry rows.
 * Pass `{ includeDescendants: true }` to roll up sub-tickets for Epics.
 */
export function scriptsForTicket(files: readonly DocFile[], key: string, options?: { includeDescendants?: boolean }): string[] {
	const keys = options?.includeDescendants
		? [key, ...descendantTickets(files, key).map((t) => t.ticket).filter((k): k is string => Boolean(k))]
		: [key];
	const refs = new Set<string>();
	const addRefs = (list?: readonly string[]) => {
		for (const ref of list ?? []) {
			const clean = ref.trim();
			if (clean) refs.add(clean);
		}
	};
	for (const k of keys) {
		const groups = ticketWork(files, k);
		const work = workFor(files, k);
		if (!work) continue;
		addRefs(work.ticket.codeRefs);
		addRefs(work.ticket.testScripts);
		for (const group of groups) {
			if (group.kind === "ticket" || group.kind === "subticket") continue;
			if (group.kind === "registry") {
				for (const reg of group.files) {
					addRefs(reg.ticketCodeRefs?.[k.toLowerCase()]);
				}
			} else if (group.kind === "test") {
				for (const doc of group.files) {
					if (doc.group !== "plans") addRefs([doc.name]);
					addRefs(doc.testScripts);
				}
			} else {
				for (const doc of group.files) {
					addRefs(doc.codeRefs);
					addRefs(doc.testScripts);
				}
			}
		}
	}
	return [...refs];
}

/**
 * Returns the specific ticket governing `filePath` (whether `filePath` is a Markdown doc,
 * a ticket bundle companion file, a plan, or a code/SQL script governed by a plan/spec/ticket).
 * Unlike `ticketAtHand()`, NEVER blindly falls back to an unrelated active ticket when `filePath`
 * has no association with any ticket!
 */
/** The tickets of a number of files: the one most of them are for first, `front` before another of as many. */
export function commonestTickets(ofFiles: readonly (readonly string[])[], front = ""): string[] {
	const counted = new Map<string, number>();
	for (const keys of ofFiles) for (const key of keys) counted.set(key, (counted.get(key) ?? 0) + 1);
	const inFront = (key: string) => (key.toLowerCase() === front.toLowerCase() ? 1 : 0);
	return [...counted].sort(([a, m], [b, n]) => n - m || inFront(b) - inFront(a)).map(([key]) => key);
}

/**
 * The tickets worth offering for a commit of these files: the one most of them are for, and those that nearly as many
 * are for. One that a single shared document names besides is none. Where more than three stand alike, none of them is
 * meant more than the others: only `front` is offered, if it is one of them.
 */
export function ticketsToOffer(ofFiles: readonly (readonly string[])[], front = ""): string[] {
	const files = (key: string) => ofFiles.filter((keys) => keys.includes(key)).length;
	const all = commonestTickets(ofFiles, front);
	const near = all.filter((key) => files(key) * 2 > files(all[0]!));
	return near.length > 3 ? near.filter((key) => key.toLowerCase() === front.toLowerCase()) : near;
}

/** Whether a text names a ticket, and not only one that begins like it. */
const names = (text: string, key: string) => new RegExp(`(?<![A-Za-z0-9_-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-])`, "i").test(text);

/**
 * The tickets a commit can be for: a script names every ticket it was ever changed for, and one that was closed long ago
 * was offered above the message instead of the one at work. A closed one is meant when it is closed in this commit (its
 * own document is among the files), or when the commits before this one were for it: something is mended after all.
 */
export function ticketsNotOver(keys: readonly string[], docs: readonly DocFile[], files: readonly string[], lastSubjects: readonly string[] = []): string[] {
	const changed = new Set(files.map((path) => slashes(path).toLowerCase()));
	return keys.filter((key) => {
		if (!ticketClosed(docs, key)) return true;
		return changed.has(slashes(documentOf(docs, key)!.path).toLowerCase()) || lastSubjects.some((subject) => names(subject, key));
	});
}

const documentOf = (docs: readonly DocFile[], key: string) => docs.find((doc) => doc.exists && doc.group === "tickets" && same(doc.ticket, key));
/** Whether a ticket's own document says that it is done or dropped. One without a document may be open. */
export const ticketClosed = (docs: readonly DocFile[], key: string): boolean => ["done", "off"].includes(toneOf(documentOf(docs, key)?.status));

/**
 * What says that a ticket is the one at work: the files that changed, somebody who made it the active one, the branch's
 * name, the scripts that changed, the open file, or that it is the only one in progress.
 */
export type TicketBy = "changes" | "chosen" | "branch" | "scripts" | "open" | "progress";
export type TicketInWork = { key: string; by: TicketBy };
export type WorkAtHand = {
	docs: readonly DocFile[];
	root?: string | null;
	/** What git says of the project's repository. */
	status?: Pick<GitStatus, "branch" | "files" | "last" | "merging"> | null;
	/** The active ticket. */
	chosen?: string;
	/** The open file, and the ticket that it is for as it stands in the editor. Asked for only where nothing else tells. */
	open?: () => string | null;
	openSays?: () => string;
};

/** A document that says its ticket counts for as much as so many scripts, which are named by every ticket they were ever changed for. */
const A_DOCUMENT = 3;
/** A document that is for more tickets than these does not say which of them is meant. So many are offered, and the active one beside them. */
const TELLS = 3;

/**
 * The tickets the work at hand can be for, the one that is meant first: what is offered for a commit, and what every
 * place that names one ticket names (ADR 0126). It is the one that the changed files belong to where they tell, by a new
 * line in the list of changes or by the documents among them; else the active one; else the one of the branch, of the
 * changed scripts or of the open file; else the only one in progress. The active one stands beside another that the
 * files tell of, and before it when they tell of both.
 */
export function ticketsInWork({ docs, root, status, chosen = "", open, openSays }: WorkAtHand): TicketInWork[] {
	const found: TicketInWork[] = [];
	const add = (by: TicketBy, keys: readonly string[]) => {
		for (const key of keys) if (key && !found.some((one) => same(one.key, key))) found.push({ key, by });
	};
	// The files of a merge are the other branch's.
	const files = status && status.merging === undefined ? status.files : [];
	const paths = files.map((file) => file.path);
	const stillMeant = (keys: readonly string[]) => ticketsNotOver(keys, docs, paths, status?.last);
	const known = docs.flatMap((doc) => doc.ticket ?? []);
	const spelled = (key: string) => documentOf(docs, key)?.ticket ?? key.toUpperCase();
	const ofBranch = ticketsOfBranch(status?.branch, known).map(spelled);
	const front = chosen || ofBranch[0] || ticketAtHand(docs);
	const chosenFirst = (keys: readonly string[]) => [...keys].sort((a, b) => Number(same(b, chosen)) - Number(same(a, chosen)));

	/** What the files tell of which something is staged, or is not; `sure` when it is not only the scripts that tell. */
	const told = (side: "staged" | "unstaged"): { keys: string[]; sure: boolean } => {
		const on = files.filter((file) => file[side]);
		const written = [...new Set(on.flatMap((file) => file.begins?.[side] ?? []).flatMap((key) => (known.length ? ticketsOfBranch(key, known) : ticketsNamed(key))).map(spelled))];
		if (written.length && written.length <= TELLS) return { keys: chosenFirst(written), sure: true };
		const named = on.map((file) => ticketsForFile(docs, file.path, root));
		// Asked once for each ticket, and not for each file that is for it.
		const meant = new Set(stillMeant([...new Set(named.flat())]));
		const each = on.map((file, at) => {
			const keys = named[at]!.filter((key) => meant.has(key));
			return { keys, says: keys.length > 0 && keys.length <= TELLS && saysItsTicket(docs, file) };
		});
		const all = ticketsToOffer(each.flatMap(({ keys, says }) => Array<string[]>(says ? A_DOCUMENT : 1).fill(keys)), front);
		// An epic changes with the tickets in it, and it is they that are worked on.
		const holds = (key: string) => Number(all.some((other) => same(documentOf(docs, other)?.parent, key)));
		const keys = chosenFirst([...all].sort((a, b) => holds(a) - holds(b)));
		return { keys, sure: each.some((one) => one.says && one.keys.includes(keys[0]!)) };
	};
	const staged = told("staged");
	const said = staged.keys.length ? staged : told("unstaged");
	if (said.sure) add("changes", said.keys);
	add("chosen", [chosen]);
	if (!chosen) add("branch", ofBranch);
	if (!said.sure) add("scripts", said.keys);
	if (!found.length) add("open", stillMeant(ticketsForFile(docs, open?.(), root)));
	if (!found.length) add("open", stillMeant([openSays?.() ?? ""]));
	if (!found.length) add("progress", stillMeant([ticketAtHand(docs)]));
	return found.filter(({ by }, at) => at < TELLS || by === "chosen");
}

/**
 * Whether a changed file is a ticket's own document, lies in its folder, or says which ticket it is for. A ticket that is
 * only written down now is seldom the one at work: it is what was noticed on the way.
 */
function saysItsTicket(docs: readonly DocFile[], file: GitStatus["files"][number]): boolean {
	const clean = slashes(file.path).toLowerCase();
	const here = docs.find((doc) => doc.exists && slashes(doc.path).toLowerCase() === clean);
	if (here?.group === "tickets" && here.ticket) return !(file.staged === "added" || file.unstaged === "untracked") || toneOf(here.status) === "active";
	return Boolean(here?.tickets?.length) || docs.some((doc) => doc.exists && doc.group === "tickets" && doc.ticketFolder && clean.startsWith(`${slashes(doc.ticketFolder).toLowerCase().replace(/\/+$/, "")}/`));
}

/**
 * Returns ALL ticket keys governing `filePath` (active tickets first), for multi-ticket
 * commit-prefix chips in Git and traceability views.
 */
export function ticketsForFile(
	files: readonly DocFile[],
	filePath?: string | null,
	root?: string | null,
	incomingLinks: readonly { path: string; line?: number }[] = [],
): string[] {
	if (!filePath) return [];
	const real = files.filter((f) => f.exists && !isCatalog(f));
	const clean = slashes(filePath).toLowerCase();
	const here = real.find((f) => slashes(f.path).toLowerCase() === clean);
	if (here) {
		if (here.group === "tickets" && here.ticket) return [here.ticket];
		if (here.group === "registries") return [];
		if (here.tickets?.length) return [...here.tickets];
		const linked = docLinkedTickets(files, filePath).map((item) => item.ticket);
		if (linked.length) {
			linked.sort((a, b) => {
				const aActive = toneOf(a.status) === "active" ? 0 : 1;
				const bActive = toneOf(b.status) === "active" ? 0 : 1;
				return aActive - bActive || (a.ticket ?? "").localeCompare(b.ticket ?? "", undefined, { numeric: true });
			});
			return linked.map((t) => t.ticket!);
		}
		// Fall through to ticketFolder & governing-doc checks when an indexed doc lacks ticket frontmatter.
	}
	const owner = real.find(
		(f) => f.group === "tickets" && f.ticket && f.ticketFolder && clean.startsWith(`${slashes(f.ticketFolder).toLowerCase().replace(/\/+$/, "")}/`),
	);
	if (owner?.ticket) return [owner.ticket];

	const gov = docsGoverningFile(files, filePath, root, incomingLinks);
	const tickets = real.filter((f) => f.group === "tickets" && f.ticket);
	const byKey = new Map(tickets.map((t) => [t.ticket!.toLowerCase(), t]));
	const candidates: DocFile[] = [];
	const seen = new Set<string>();
	const pushKey = (k: string) => {
		const kl = k.toLowerCase();
		if (seen.has(kl)) return;
		const t = byKey.get(kl);
		if (t) {
			seen.add(kl);
			candidates.push(t);
		}
	};
	for (const g of gov) {
		if (g.file.group === "tickets" && g.file.ticket) pushKey(g.file.ticket);
		else if (g.file.group === "plans" || g.file.group === "specs") {
			for (const k of g.file.tickets ?? []) pushKey(k);
		} else if (g.file.group === "registries" && g.file.ticketCodeRefs) {
			for (const [k, scripts] of Object.entries(g.file.ticketCodeRefs)) {
				if (scripts.some((s) => codeMatchesRef(filePath, s, root))) pushKey(k);
			}
		}
	}
	// The tests of a script belong to its ticket, which seldom names them.
	const tested = /^(.+?)_?Tests?$/i.exec(stripExt(clean.slice(clean.lastIndexOf("/") + 1)))?.[1];
	if (!candidates.length && tested) {
		for (const t of tickets) {
			const named = [...(t.namesScripts ?? []), ...(t.codeRefs ?? []).map((ref) => stripExt(slashes(ref)).replaceAll("/", "."))];
			if (named.some((name) => name.toLowerCase().split(".").slice(-2).includes(tested))) pushKey(t.ticket!);
		}
	}
	// An epic names the scripts of all its tickets, and is in progress as long as any of them: the ticket itself is meant.
	const holds = (a: DocFile) => (candidates.some((b) => b !== a && same(b.parent, a.ticket)) ? 1 : 0);
	candidates.sort((a, b) => {
		const aActive = toneOf(a.status) === "active" ? 0 : 1;
		const bActive = toneOf(b.status) === "active" ? 0 : 1;
		return holds(a) - holds(b) || aActive - bActive || (a.ticket ?? "").localeCompare(b.ticket ?? "", undefined, { numeric: true });
	});
	return candidates.map((t) => t.ticket!);
}

export function ticketForFile(
	files: readonly DocFile[],
	filePath?: string | null,
	root?: string | null,
	incomingLinks: readonly { path: string; line?: number }[] = [],
): string {
	return ticketsForFile(files, filePath, root, incomingLinks)[0] ?? "";
}
