// What a release is made of (ADR 0065): the files in the commits that name its tickets, and what a ticket, its plan or
// its specification links to. Nothing else: not what those files call, and not what only uses a setting of theirs.
import { CODE_FILE, isNamed, scriptCallName } from "./callPath";
import { classifyDeploymentArtifact, REMOVED } from "./docExport";
import { languageFor } from "./languages";
import { isDataSourceName } from "./lexicalTokens";
import { byName } from "./nameOrder";
import type { TicketGitCommit } from "./protocol";
import { codeMatchesRef } from "./workContext";

export type TicketSource = {
	key: string;
	/** Newest first, as git lists them. */
	commits: readonly TicketGitCommit[];
	/** Code the ticket, its plan or its specification links to: paths, or names as STARLIMS has them. */
	links: readonly string[];
	/** Names in a registry's row of the ticket: of a script as well as of a table, so only those that are a file count. */
	names?: readonly string[];
	tests: readonly string[];
};

export type ReleaseScript = { ref: string; kind: string; ticket: string; note?: string };

export type ReleaseContents = {
	scripts: ReleaseScript[];
	tests: { ref: string; ticket: string; note?: string }[];
	/** SQL files: which of them make a table and which only fill one is in their text. */
	sql: { path: string; ticket: string; note?: string }[];
	/** Changed for a ticket, there, and neither a document nor of a kind that has a list above. */
	other: { path: string; ticket: string }[];
	/** Changed for a ticket, and neither there any more nor taken away or renamed by one of the tickets. */
	gone: { path: string; ticket: string }[];
	/** The tickets of which no commit and no link says what they changed. */
	unknown: string[];
	/** The tickets whose commits touch nothing but documents. */
	documentsOnly: string[];
	/** The tickets whose commits changed code of which nothing is left. */
	undone: string[];
};

export const LINKED_ONLY = "linked, no commit";

const isCode = (path: string) => /\.xfd$/i.test(path) || languageFor(path) === "ssl";
const isSql = (path: string) => languageFor(path) === "sql";
const DOCUMENT = /\.(?:md|markdown|csv|tsv|tab)$/i;
/** A tool's own file or folder, such as ".gitignore": it says nothing of the application. */
const DOTTED = /(?:^|\/)\.[^/]/;

const inside = (path: string, folder: string) => {
	const clean = folder.replace(/\\/g, "/").replace(/^\.?\/+|^\.$|\/+$/g, "").toLowerCase();
	return clean ? path.toLowerCase().startsWith(`${clean}/`) : false;
};

/**
 * `files` are the workspace's, from its folder, with "/" between their parts. `moves` are the later commits that renamed
 * or removed files, newest first: they say where a file went that is `gone` without them. `others` are the names of the
 * workspace's further folders, which a path in one of them begins with.
 */
export function releaseContents(
	tickets: readonly TicketSource[],
	files: readonly string[],
	folders: { code: string; tests: string; docs: string },
	moves: readonly TicketGitCommit[] = [],
	others: readonly string[] = [],
): ReleaseContents {
	const within = (path: string, folder: string) => inside(path, folder) || others.some((name) => inside(path, `${name}/${folder}`));
	const kindOf = (path: string): "test" | "sql" | "script" | null => {
		if (within(path, folders.docs)) return null;
		if (within(path, folders.tests)) return isCode(path) ? "test" : null;
		if (isSql(path)) return "sql";
		// A folder of its own for the code holds nothing that is not: a form's resources go along with it.
		return isCode(path) || (within(path, folders.code) && !DOCUMENT.test(path)) ? "script" : null;
	};
	const isOther = (path: string) => !kindOf(path) && !within(path, folders.docs) && !DOCUMENT.test(path) && !DOTTED.test(path);
	const there = new Map(files.map((path) => [path.toLowerCase(), path]));

	// The commits of all tickets as they were made: what one added and the next renamed is one new file.
	const keysOf = new Map<string, Set<string>>();
	const commits = new Map<string, TicketGitCommit>();
	const places = new Map<string, number>();
	for (const ticket of tickets) {
		ticket.commits.forEach((commit, at) => {
			commits.set(commit.sha, commit);
			places.set(commit.sha, Math.max(places.get(commit.sha) ?? 0, at));
			const keys = keysOf.get(commit.sha) ?? new Set();
			keysOf.set(commit.sha, keys.add(ticket.key));
		});
	}
	const inOrder = [...commits.values()].sort((a, b) => a.time - b.time || places.get(b.sha)! - places.get(a.sha)!);
	type Seen = { tickets: Set<string>; isNew: boolean; path: string };
	const changed = new Map<string, Seen>();
	const removed = new Map<string, Seen>();
	/** What was taken away once: a merge says again what the commits it brings have done. */
	const left = new Map<string, Seen>();
	/** Where a commit of a ticket moved a file to. */
	const movedTo = new Map<string, string>();
	const take = (path: string, keys: Iterable<string>, isNew: boolean, before?: Seen): Seen => {
		const held = changed.get(path);
		const seen: Seen = {
			path,
			isNew: held?.isNew ?? before?.isNew ?? isNew,
			tickets: new Set([...(before?.tickets ?? []), ...(held?.tickets ?? []), ...keys]),
		};
		changed.set(path, seen);
		return seen;
	};
	const takeAway = (path: string, keys: Iterable<string>) => {
		const seen = take(path, keys, false, left.get(path));
		changed.delete(path);
		left.set(path, seen);
		if (!seen.isNew) removed.set(path, seen);
		return seen;
	};
	for (const commit of inOrder) {
		const keys = keysOf.get(commit.sha)!;
		for (const file of commit.files) {
			if (file.inWorkspace === false) continue;
			const how = file.status.trim().toUpperCase()[0];
			if (how === "D") takeAway(file.path, keys);
			else {
				const before = how === "R" && file.from ? takeAway(file.from, keys) : undefined;
				if (before) movedTo.set(before.path, file.path);
				// Made again where one was taken away: the one there is put over it.
				const again = removed.delete(file.path);
				take(file.path, keys, (how === "A" || how === "C") && !again, before);
			}
		}
	}

	const scripts = new Map<string, { ref: string; kind: string; tickets: Set<string>; note?: string }>();
	const tests = new Map<string, { ref: string; tickets: Set<string>; note?: string }>();
	const sql = new Map<string, { path: string; tickets: Set<string>; note?: string }>();
	const other = new Map<string, { path: string; tickets: Set<string> }>();
	const put = (path: string, keys: Iterable<string>, note?: string) => {
		const id = path.toLowerCase();
		const kind = kindOf(path);
		const held = kind === "script" ? scripts.get(id) : kind === "test" ? tests.get(id) : sql.get(id);
		if (held) for (const key of keys) held.tickets.add(key);
		else if (kind === "script") scripts.set(id, { ref: path, kind: classifyDeploymentArtifact(path), tickets: new Set(keys), ...(note ? { note } : {}) });
		else if (kind === "test") tests.set(id, { ref: path, tickets: new Set(keys), ...(note ? { note } : {}) });
		else if (kind === "sql") sql.set(id, { path, tickets: new Set(keys), ...(note ? { note } : {}) });
	};
	// A file that is not there any more was renamed or removed by a commit that names none of the tickets.
	const gone: Seen[] = [];
	const later = [...moves].reverse();
	const wentTo = (path: string): string | undefined => {
		let at = path;
		for (const commit of later) {
			for (const file of commit.files) if (file.status[0] === "R" && file.from?.toLowerCase() === at.toLowerCase()) at = file.path;
		}
		return there.get(at.toLowerCase());
	};
	for (const seen of changed.values()) {
		const path = there.get(seen.path.toLowerCase());
		if (path && isOther(path)) other.set(path.toLowerCase(), { path, tickets: seen.tickets });
		else if (path) put(path, seen.tickets);
		else if (kindOf(seen.path)) {
			const now = wentTo(seen.path);
			if (now && kindOf(now)) put(now, seen.tickets, `was ${seen.path}`);
			else gone.push(seen);
		}
	}
	/** What a ticket still links to by a name it no longer has: null when that was taken away, undefined when it was never here. */
	const nowAt = (ref: string): string | null | undefined => {
		const was = [...left.keys()].filter((path) => path.toLowerCase() === ref.toLowerCase() || codeMatchesRef(path, ref));
		for (const path of was) {
			let at: string | undefined = path;
			for (let steps = 0; at && steps < 100 && !there.has(at.toLowerCase()); steps++) at = movedTo.get(at);
			const found = (at && there.get(at.toLowerCase())) || wentTo(path);
			if (found) return found;
		}
		return was.length ? null : wentTo(ref);
	};
	for (const ticket of tickets) {
		const link = (ref: string, asTest: boolean, named: boolean) => {
			const clean = ref.trim().replace(/\\/g, "/").replace(/^\.?\/+/, "");
			if (!clean) return;
			const exact = there.get(clean.toLowerCase());
			const found = exact ? [exact] : files.filter((path) => codeMatchesRef(path, clean));
			if (found.length) {
				for (const path of found) {
					if (asTest && kindOf(path) !== "test") tests.set(path.toLowerCase(), { ref: path, tickets: new Set([...(tests.get(path.toLowerCase())?.tickets ?? []), ticket.key]) });
					else put(path, [ticket.key], LINKED_ONLY);
				}
				return;
			}
			const now = nowAt(clean);
			// Taken away or renamed by the release itself: that is in the list, and the old name is nothing to import.
			if (now) put(now, [ticket.key], LINKED_ONLY);
			if (now !== undefined || named) return;
			const into = asTest ? tests : scripts;
			const held = into.get(clean.toLowerCase());
			if (held) held.tickets.add(ticket.key);
			else if (asTest) tests.set(clean.toLowerCase(), { ref: clean, tickets: new Set([ticket.key]) });
			else scripts.set(clean.toLowerCase(), { ref: clean, kind: classifyDeploymentArtifact(clean), tickets: new Set([ticket.key]), note: "linked, not in this folder" });
		};
		for (const ref of ticket.tests) link(ref, true, false);
		for (const ref of ticket.links) link(ref, false, false);
		for (const ref of ticket.names ?? []) link(ref, false, true);
	}
	for (const id of tests.keys()) scripts.delete(id);

	const taken = [...removed.values()].filter((seen) => kindOf(seen.path) === "script" && !there.has(seen.path.toLowerCase()));
	const known = new Set([...scripts.values(), ...tests.values(), ...sql.values(), ...other.values(), ...taken, ...gone].flatMap((each) => [...each.tickets]));
	const rest = tickets.filter((ticket) => !known.has(ticket.key));
	const touched = (ticket: TicketSource) => ticket.commits.flatMap((commit) => commit.files.filter((file) => file.inWorkspace !== false));
	const named = (of: readonly TicketSource[]) => of.map((ticket) => ticket.key);
	const code = (ticket: TicketSource) => touched(ticket).some((file) => [file.path, file.from].some((path) => path && (kindOf(path) || isOther(path))));

	const keys = (set: Set<string>) => [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(", ");
	return {
		scripts: [
			...[...scripts.values()].map(({ tickets: of, ...rest }) => ({ ...rest, ticket: keys(of) })),
			...taken.map((seen) => ({ ref: seen.path, kind: REMOVED, ticket: keys(seen.tickets) })),
		],
		tests: [...tests.values()].map(({ tickets: of, ...rest }) => ({ ...rest, ticket: keys(of) })),
		sql: [...sql.values()].map(({ tickets: of, ...rest }) => ({ ...rest, ticket: keys(of) })),
		other: [...other.values()].map(({ path, tickets: of }) => ({ path, ticket: keys(of) })),
		gone: gone.map((seen) => ({ path: seen.path, ticket: keys(seen.tickets) })),
		unknown: named(rest.filter((ticket) => !touched(ticket).length)),
		documentsOnly: named(rest.filter((ticket) => touched(ticket).length && !code(ticket))),
		undone: named(rest.filter(code)),
	};
}

/**
 * A call out of one file: `to` is null where the language server found nothing by that name in the folder. `name` is as
 * it stands in the call, "Orders.Desk.Open". `whole` where that is a script and nothing in it, as an :INCLUDE, a class and
 * a data source are named: of another one the last part may be a procedure. `like` is a script of that name in another
 * category, where the one that is called is not here.
 */
export type ReleaseCall = { from: string; to: string | null; name: string; like?: string; whole?: boolean; at?: { path: string; line: number } };
export type CalledOutside = { name: string; by: string[] };

/** A code file, with what may be looked for in it. */
export type CodeFile = { path: string; sort: "script" | "class" | "data"; procedures: readonly string[] };
/**
 * What a call may mean that the language server did not find. `to` is the file of exactly that name: the server does not
 * find a category with a dot in a plain folder (L37 in docs/LSP-REQUESTS.md). Where there is none, `like` has the files
 * of that name in other categories, with the procedure that is called: one of them may be what was moved or renamed.
 */
export function filesMeant(files: readonly CodeFile[]): (name: string, kind?: string) => { to?: string; like: string[] } {
	const named = new Map<string, CodeFile[]>();
	for (const file of files) {
		const name = file.path.slice(Math.max(file.path.lastIndexOf("/"), file.path.lastIndexOf("\\")) + 1).replace(CODE_FILE, "").toLowerCase();
		named.set(name, [...(named.get(name) ?? []), file]);
	}
	return (called, kind = "") => {
		const whole = /^(?:include|runds|inherit|create)/i.test(kind);
		const name = (whole ? called : before(called)).toLowerCase();
		if (!before(name)) return { like: [] };
		const procedure = whole ? "" : lastOf(called).toLowerCase();
		const fits = ({ sort }: CodeFile) => (/^runds/i.test(kind) ? sort === "data" : /^(?:inherit|create)/i.test(kind) ? sort === "class" : sort !== "data");
		const all = (named.get(lastOf(name)) ?? []).filter(fits);
		const has = (of: readonly CodeFile[]) => of.filter(({ procedures }) => !procedure || procedures.some((one) => one.toLowerCase() === procedure)).map(({ path }) => path);
		const own = all.filter(({ path }) => isNamed(path, name));
		return own.length ? { to: has(own)[0], like: [] } : { like: has(all) };
	};
}

/** A name without its last part: a script's category, or the script of a procedure. Without a dot there is none. */
const before = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf(".")));
const lastOf = (name: string) => name.slice(name.lastIndexOf(".") + 1);

type ScriptsHere = Map<string, { name: string; paths: string[] }>;

/**
 * The scripts and data sources of a folder by the name they are called by, in small letters. A copy that is kept beside a
 * ticket has the name of a script as well, and is none: nothing among the documents runs.
 */
function scriptsHere(files: readonly string[], codeFolder: string, docsFolder: string): ScriptsHere {
	const here: ScriptsHere = new Map();
	for (const path of files) {
		if (!CODE_FILE.test(path) || inside(path, docsFolder)) continue;
		const name = scriptCallName(path, codeFolder);
		const one = here.get(name.toLowerCase()) ?? { name, paths: [] };
		one.paths.push(path);
		here.set(name.toLowerCase(), one);
	}
	return here;
}

/**
 * The script that a call names: the one of its whole name, or of all but the last part where the server found something,
 * which is then a procedure of it. That goes before what the server found: it gives every script of the name whatever its
 * category, and does not know one called by its name alone, "Rain.Days.DaySum", where the category has a dot.
 */
const scriptCalled = (here: ScriptsHere, { to, name, whole }: ReleaseCall) => here.get(name.toLowerCase()) ?? (to !== null && !whole ? here.get(before(name.toLowerCase())) : undefined);

/**
 * What the scripts of a release call that is not in it (ADR 0065): `unchanged` is in the folder, and no ticket changed it;
 * `missing` is not in the folder at all. Neither is added to the release. Both have to be on the target already. `files`
 * are the folder's.
 */
export function calledOutside(scripts: readonly ReleaseScript[], calls: readonly ReleaseCall[], files: readonly string[], codeFolder = "", docsFolder = "docs"): { unchanged: CalledOutside[]; missing: CalledOutside[] } {
	const here = scriptsHere(files, codeFolder, docsFolder);
	const held = new Map(scripts.filter((script) => script.kind !== REMOVED).map((script) => [script.ref.toLowerCase(), script.ref]));
	const found = { unchanged: new Map<string, CalledOutside>(), missing: new Map<string, CalledOutside>() };
	for (const call of calls) {
		const by = held.get(call.from.toLowerCase());
		const given = call.to !== null && !inside(call.to, docsFolder) ? call.to : undefined;
		const all = scriptCalled(here, call)?.paths ?? (given ? [given] : []);
		// A data source may go by the same name as a script, and one that is run as such the server finds itself.
		const runs = all.filter((path) => !isDataSourceName(path));
		const paths = runs.length ? runs : all;
		const to = all.find((path) => path === given) ?? paths.find((path) => held.has(path.toLowerCase())) ?? paths.find((path) => inside(path, codeFolder)) ?? paths[0];
		if (!by || (to && held.has(to.toLowerCase()))) continue;
		const into = to ? found.unchanged : found.missing;
		const id = (to ?? call.name).toLowerCase();
		const one = into.get(id) ?? { name: to ?? call.name, by: [] };
		if (!one.by.includes(by)) one.by.push(by);
		into.set(id, one);
	}
	const sorted = (of: Map<string, CalledOutside>) => [...of.values()].map((one) => ({ ...one, by: one.by.sort(byName) })).sort((a, b) => byName(a.name, b.name));
	return { unchanged: sorted(found.unchanged), missing: sorted(found.missing) };
}

/** One way to read a call: the script it names as it is written, in small letters, and whether a procedure stands behind it. */
type Reading = { said: string; id: string; category: string; script: string; procedure: boolean };

/**
 * The scripts and procedures that are called and are not in the folder, though others of their category are: one was
 * renamed, moved or not brought along. `now` is what is here instead: the script by the category's new name.
 *
 * A category of which nothing is here is somebody else's, a vendor's mostly, unless it was renamed. Then all scripts that
 * are called in it are here in one other category, and there are two of them at least: with one the name is chance. One is
 * enough where the server led the call to that script, and where the category only lost its dot or got one.
 *
 * How the folders are named is the project's own affair. So a folder's name is what its scripts are called by only where a
 * call has it, or where every other category that is called goes by its folder's. Then the server has to have led one of
 * the calls there: what only forms and the scheduler start is called by no script, and has a Load and a Save as a vendor's
 * category does. And a script that calls one of its own name in another category may be a cover for that. Where each one
 * called there has such a cover, no category was renamed.
 */
export function callsToNothing(calls: readonly ReleaseCall[], files: readonly string[], codeFolder = "", docsFolder = "docs"): (CalledOutside & { now?: string; at?: ReleaseCall["at"] })[] {
	const here = scriptsHere(files, codeFolder, docsFolder);
	const categories = new Set([...here.keys()].map(before).filter(Boolean));
	const dots = (category: string) => category.split(".").length;
	const lengths = new Set([...categories].map(dots));
	/** The script that a call leads to, or one like it, by its name in small letters. */
	const ledTo = ({ to, like }: ReleaseCall) => {
		const led = to ?? like;
		return !led || inside(led, docsFolder) ? "" : scriptCallName(led, codeFolder).toLowerCase();
	};
	const read = (name: string, parts: number): Reading => {
		const said = name.split(".").slice(0, parts).join(".");
		const id = said.toLowerCase();
		return { said, id, category: before(id), script: lastOf(id), procedure: said !== name };
	};
	/** What a call can mean: of a name that is run the last part may be the script, "Rain.Days.DaySum", or a procedure of it. */
	const readings = (call: ReleaseCall): Reading[] => {
		const parts = call.name.split(".").length;
		const alone = read(call.name, parts);
		if (call.whole || parts === 2) return [alone];
		const inIt = read(call.name, parts - 1);
		const there = [alone, inIt].find(({ id }) => here.has(id));
		if (there) return [there];
		const script = lastOf(ledTo(call));
		if (script && (script !== alone.script || script === inIt.script)) return [inIt];
		return script && !categories.has(inIt.category) ? [alone] : [alone, inIt];
	};
	// One with nothing before or behind a dot, "Rain.", is still being written.
	const all = calls.filter(({ from, name }) => name.includes(".") && !name.split(".").includes("") && !inside(from, docsFolder)).map((call) => ({ call, means: readings(call) }));
	/** What is a category, and so no script: those that are here, and what the calls name as one or have before two more parts. */
	const named = new Set([...categories, ...all.map(({ means }) => means.at(-1)!.category)]);
	for (const one of all)
		if (one.means.length > 1) one.means = one.means.filter(({ id, category, procedure }) => (procedure ? !named.has(id) : named.has(category) || (one.call.to === null && !one.call.like && lengths.has(dots(category)))));

	/** Of each category that is called, its scripts that are. */
	const calledOf = new Map<string, Set<string>>();
	/** The categories that a call names as their folder is named, and those that it names otherwise, with the folders it led to. */
	const known = new Set<string>();
	const others = new Map<string, Set<string>>();
	/** The categories of the calls that can be read in one way only. */
	const sure = new Set<string>();
	/** "category folder script": the script of the folder calls the one of its own name in the category. */
	const covers = new Set<string>();
	for (const { call, means } of all) {
		const from = scriptCallName(call.from, codeFolder).toLowerCase();
		const led = ledTo(call);
		if (means.length === 1) sure.add(means[0]!.category);
		for (const { id, category, script } of means) {
			calledOf.set(category, (calledOf.get(category) ?? new Set()).add(script));
			if (lastOf(from) === script) covers.add(`${category} ${before(from)} ${script}`);
			if (here.has(id)) known.add(category);
			else if (lastOf(led) === script) others.set(category, (others.get(category) ?? new Set()).add(before(led)));
		}
	}
	const covered = (category: string, folder: string) => [...calledOf.get(category)!].every((script) => covers.has(`${category} ${folder} ${script}`));
	/** That it lost a dot only a sure call tells: "Rain.Check.Peak" may be a procedure of a script that is gone, beside a Rain.Peak. */
	const sameButForDots = (one: string, other: string) => (sure.has(one) && `${one}.`.startsWith(`${other}.`)) || `${other}.`.startsWith(`${one}.`);
	/** The one category that has every script that is called as one of `category`, which has none itself. */
	const renamed = (category: string): string | undefined => {
		if (categories.has(category)) return undefined;
		const scripts = [...calledOf.get(category)!];
		const has = [...categories].filter((other) => !covered(category, other) && scripts.every((script) => here.has(`${other}.${script}`)));
		const called = has.filter((other) => known.has(other) && (scripts.length > 1 || sameButForDots(category, other)));
		const byFolders = known.size > 0 && [...others].every(([other, folders]) => other === category || [...folders].every((folder) => known.has(folder)));
		const ledThere = has.some((other) => others.get(category)?.has(other));
		const now = !called.length && scripts.length > 1 && byFolders && ledThere ? has : called;
		return now.length === 1 ? now[0] : undefined;
	};
	const renames = new Map([...calledOf.keys()].map((category) => [category, renamed(category)]));

	const lost = new Map<string, CalledOutside & { now?: string; at?: ReleaseCall["at"] }>();
	for (const { call, means } of all) {
		const led = ledTo(call);
		const isLed = ({ script }: Reading) => lastOf(led) === script;
		/** The script by the category's new name; and where the category was not renamed, or that is not known, the one the server led to. */
		const nowOf = (one: Reading) => {
			const now = renames.get(one.category);
			if (now) return here.get(`${now}.${one.script}`)?.name;
			return isLed(one) && known.has(before(led)) && !covered(one.category, before(led)) ? here.get(led)?.name : undefined;
		};
		const [there] = means.filter(({ id }) => here.has(id));
		// The script is here. It is right without a procedure, and with one that the server found.
		if (there && (call.to !== null || !there.procedure)) continue;
		const one = there ?? means.find(nowOf) ?? means.find((one) => categories.has(one.category) && !isLed(one));
		if (!one) continue;
		const said = there ? call.name : one.said;
		const now = nowOf(one);
		const held = lost.get(said.toLowerCase()) ?? { name: said, by: [], ...(now ? { now } : {}), ...(call.at ? { at: call.at } : {}) };
		if (!held.by.includes(call.from)) held.by.push(call.from);
		lost.set(said.toLowerCase(), held);
	}
	return [...lost.values()].sort((a, b) => byName(a.name, b.name));
}

/**
 * Whether a SQL file is to be run at the system. One that only adds rows, or only reads, is not; one of which that is not
 * plain is, since a step too many is seen and one that is left out is not. The words are looked for anywhere outside
 * comments, strings and quoted names: a guard, a block or a line without ";" may stand before them.
 */
export function changesDatabase(sql: string): boolean {
	const bare = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"[^"\n]*"|\[[^\]\n]*\]/g, " ");
	if (/\b(?:create|alter|drop|grant|revoke|deny|rename|truncate|update|merge|exec(?:ute)?|call|comment\s+on)\b/i.test(bare)) return true;
	if (/\bselect\b(?:(?!\binsert\b|;)[\s\S])*?\binto\b/i.test(bare)) return true;
	return /\bdelete\b/i.test(bare) && !/\binsert\b/i.test(bare);
}
