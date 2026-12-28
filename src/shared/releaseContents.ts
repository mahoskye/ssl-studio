// What a release is made of (ADR 0065): the files in the commits that name its tickets, and what a ticket, its plan or
// its specification links to. Nothing else: not what those files call, and not what only uses a setting of theirs.
import { CODE_FILE, scriptCallName } from "./callPath";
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
 * a data source are named: of another one the last part may be a procedure.
 */
export type ReleaseCall = { from: string; to: string | null; name: string; whole?: boolean; at?: { path: string; line: number } };
export type CalledOutside = { name: string; by: string[] };

/**
 * The scripts and data sources of a folder by the name they are called by, in small letters. A call that the server found
 * nothing for is looked up in it: a script called by its name alone, "Rain.Days.DaySum", the server does not know where
 * its category has a dot.
 */
function scriptsHere(files: readonly string[], codeFolder: string): Map<string, { name: string; paths: string[] }> {
	const here = new Map<string, { name: string; paths: string[] }>();
	for (const path of files) {
		if (!CODE_FILE.test(path)) continue;
		const name = scriptCallName(path, codeFolder);
		const one = here.get(name.toLowerCase()) ?? { name, paths: [] };
		one.paths.push(path);
		here.set(name.toLowerCase(), one);
	}
	return here;
}

/**
 * What the scripts of a release call that is not in it (ADR 0065): `unchanged` is in the folder, and no ticket changed it;
 * `missing` is not in the folder at all. Neither is added to the release. Both have to be on the target already. `files`
 * are the folder's.
 */
export function calledOutside(scripts: readonly ReleaseScript[], calls: readonly ReleaseCall[], files: readonly string[], codeFolder = ""): { unchanged: CalledOutside[]; missing: CalledOutside[] } {
	const here = scriptsHere(files, codeFolder);
	const held = new Map(scripts.filter((script) => script.kind !== REMOVED).map((script) => [script.ref.toLowerCase(), script.ref]));
	const found = { unchanged: new Map<string, CalledOutside>(), missing: new Map<string, CalledOutside>() };
	for (const { from, to: given, name } of calls) {
		const by = held.get(from.toLowerCase());
		const all = here.get(name.toLowerCase())?.paths ?? [];
		// A data source may go by the same name as a script, and one that is run as such the server finds itself.
		const runs = all.filter((path) => !isDataSourceName(path));
		const paths = runs.length ? runs : all;
		// A copy that is kept beside a ticket has the name as well, and is not what runs.
		const to = given ?? paths.find((path) => held.has(path.toLowerCase())) ?? paths.find((path) => inside(path, codeFolder)) ?? paths[0];
		if (!by || (to && held.has(to.toLowerCase()))) continue;
		const into = to ? found.unchanged : found.missing;
		const id = (to ?? name).toLowerCase();
		const one = into.get(id) ?? { name: to ?? name, by: [] };
		if (!one.by.includes(by)) one.by.push(by);
		into.set(id, one);
	}
	const sorted = (of: Map<string, CalledOutside>) => [...of.values()].map((one) => ({ ...one, by: one.by.sort(byName) })).sort((a, b) => byName(a.name, b.name));
	return { unchanged: sorted(found.unchanged), missing: sorted(found.missing) };
}

/** The folder of a script's name and its own name; without a folder it has only the first, as `split` gave it. */
const folderAndName = (name: string) => (name.includes(".") ? [name.slice(0, name.lastIndexOf(".")), name.slice(name.lastIndexOf(".") + 1)] : [name]);

/**
 * The scripts and procedures that are called and are not in the folder, though others of their category are: one was
 * renamed, moved or not brought along. Of a category with nothing here nothing can be said, unless its scripts are here in
 * another one: then the category was renamed, and `now` is what the script goes by. `files` are the folder's.
 * A call that the server led to a procedure of that name in a script of another name leads nowhere all the same. One whose
 * script lies in a folder of another name does not: how the folders are named is the project's own affair. But where
 * others call the scripts of that folder by its name, that is what they are called. A script that calls one of its own name
 * in the other category may be a cover for that. Where each one that is called there has such a cover, no category was renamed.
 * Otherwise `now` is a script to look at, and may still not be meant: a cover and a renamed script look the same from here.
 */
export function callsToNothing(calls: readonly ReleaseCall[], files: readonly string[], codeFolder = ""): (CalledOutside & { now?: string; at?: ReleaseCall["at"] })[] {
	const here = scriptsHere(files, codeFolder);
	const categories = new Set([...here.keys()].filter((name) => name.includes(".")).map((name) => name.slice(0, name.lastIndexOf("."))));
	/** A name whose first `n` parts are its category. A category may have dots of its own, "Rain.Days". */
	const read = (name: string, n: number): { category: string; script: string; procedure?: string } => {
		const parts = name.split(".");
		return { category: parts.slice(0, n).join("."), script: parts[n]!, procedure: parts[n + 1] };
	};
	/** How many parts of a name are its category, where the call says so: it names a script, or the server has found what it means. */
	const told = ({ to, name, whole }: ReleaseCall): number | undefined => {
		const parts = name.toLowerCase().split(".");
		if (whole || parts.length === 2) return parts.length - 1;
		if (to === null) return undefined;
		const script = folderAndName(scriptCallName(to, codeFolder).toLowerCase()).at(-1);
		return parts.at(-1) === script && parts.at(-2) !== script ? parts.length - 1 : parts.length - 2;
	};
	// One with nothing before or behind a dot, "Rain.", is still being written.
	const dotted = calls.filter(({ name }) => name.includes(".") && !name.split(".").includes(""));
	const length = (category: string) => category.split(".").length;
	/** The categories that are known: those that are here, and those that such a call names. */
	const named = new Set(categories);
	/** What a longer name begins with, "Rain.Hours" of "Rain.Hours.HourSum.Of": a category or a part of one, and no script. */
	const begun = new Set<string>();
	for (const call of dotted) {
		const n = told(call);
		if (n) named.add(read(call.name.toLowerCase(), n).category);
		else begun.add(call.name.toLowerCase().split(".").slice(0, -2).join("."));
	}
	const lengths = new Set([...named].map(length));
	/**
	 * What a name can mean. Of one that is told nowhere the last part is the script or a procedure of it: what is here says
	 * which, or else that a category goes by what would be the script. Where nothing does it is both, as far as a known category
	 * has as many dots, and the script first: a procedure the server mostly finds, whatever its script is called.
	 */
	const readings = (call: ReleaseCall) => {
		const { name } = call;
		const n = told(call);
		if (n) return [read(name, n)];
		const last = name.split(".").length - 1;
		const both = [last, last - 1].map((n) => read(name, n));
		const there = both.find(({ category, script }) => here.has(`${category}.${script}`.toLowerCase()));
		if (there) return [there];
		return both.filter(({ category, script, procedure }) => {
			const whole = `${category}.${script}`.toLowerCase();
			return lengths.has(length(category)) && !(procedure && (named.has(whole) || begun.has(whole)));
		});
	};
	/** Of each category that is called, its scripts that are; and the categories that a call names as their folder is named. */
	const calledOf = new Map<string, Set<string>>();
	const known = new Set<string>();
	/** By "category folder": the scripts of the folder that call one of their own name in the category. */
	const covers = new Map<string, Set<string>>();
	const covered = (category: string, folder: string) => {
		const by = covers.get(`${category} ${folder}`);
		return by !== undefined && [...calledOf.get(category)!].every((script) => by.has(script));
	};
	for (const call of dotted) {
		const [folder, caller] = folderAndName(scriptCallName(call.from, codeFolder).toLowerCase());
		for (const { category, script } of readings({ ...call, name: call.name.toLowerCase() })) {
			if (caller === script && folder !== category) covers.set(`${category} ${folder}`, (covers.get(`${category} ${folder}`) ?? new Set()).add(script));
			calledOf.set(category, (calledOf.get(category) ?? new Set()).add(script));
			if (here.has(`${category}.${script}`)) known.add(category);
		}
	}
	/**
	 * The one category that has every script that is called as one of `category`, which has none itself. Where nothing but one
	 * name says that there was such a category, the name may be a procedure's as well: then at least the dots have to be as many.
	 */
	const renamed = (category: string): string | undefined => {
		if (categories.has(category)) return undefined;
		const all = [...calledOf.get(category)!];
		const sure = named.has(category) || all.length > 1;
		const has = [...known].filter((other) => !covered(category, other) && (sure || length(other) === length(category)) && all.every((script) => here.has(`${other}.${script}`)));
		return has.length === 1 ? has[0] : undefined;
	};
	const renames = new Map<string, string | undefined>();
	const nowIn = (category: string) => (renames.has(category) ? renames.get(category) : (renames.set(category, renamed(category)), renames.get(category)));
	/**
	 * The readings that are left when all calls are known. A category that is known goes before one that is only guessed at:
	 * that a script elsewhere has the name of the last part is chance, and with a second one it is a rename.
	 */
	const likely = (call: ReleaseCall) => {
		const all = readings(call);
		const [guess, other] = all;
		return other && named.has(other.category.toLowerCase()) && calledOf.get(guess!.category.toLowerCase())!.size < 2 ? [other] : all;
	};
	const lost = new Map<string, CalledOutside & { now?: string; at?: ReleaseCall["at"] }>();
	for (const call of dotted) {
		const { from, to, name, at } = call;
		const own = to === null ? "" : scriptCallName(to, codeFolder);
		const [folder, file] = folderAndName(own.toLowerCase());
		for (const { category, script, procedure } of likely(call)) {
			const whole = `${category}.${script}`;
			const isHere = here.has(whole.toLowerCase());
			// Without a procedure in it the call is right, whether or not the server found the script.
			if (isHere && (to !== null || !procedure)) break;
			const sameScript = own !== "" && `.${own}`.toLowerCase().endsWith(`.${script.toLowerCase()}`);
			// Found under the script's own name, in a folder that goes by another: that one's name, or the project's own way.
			const now = sameScript && file && known.has(folder!) && !covered(category.toLowerCase(), folder!) ? own : here.get(`${nowIn(category.toLowerCase())}.${script.toLowerCase()}`)?.name;
			if (!now && (sameScript || !categories.has(category.toLowerCase()))) continue;
			const said = isHere ? name : whole;
			const one = lost.get(said.toLowerCase()) ?? { name: said, by: [], ...(now ? { now } : {}), ...(at ? { at } : {}) };
			if (!one.by.includes(from)) one.by.push(from);
			lost.set(said.toLowerCase(), one);
			break;
		}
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
