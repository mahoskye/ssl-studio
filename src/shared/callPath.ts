// The name other scripts call a file by. STARLIMS files a script under a category, and a project keeps each
// category as a folder: `src/DueDates/DueRules.ssl` is called as `DueDates.DueRules`. The language server names a
// script without its category, so a call written from its name alone was not one that runs (ADR 0073).

/** A script or a data source. */
export const CODE_FILE = /\.(ssl|srvscr|ds)(\.txt)?$/i;

/** `Category.Script` for a code file, from its path in the project and the folder the project keeps its code in. */
export function scriptCallName(rel: string, codeFolder = ""): string {
	const parts = rel.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
	const code = codeFolder.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
	const inCode = code.length > 0 && parts.length > code.length && code.every((p, i) => p.toLowerCase() === parts[i]!.toLowerCase());
	const own = inCode ? parts.slice(code.length) : parts;
	const name = (own.at(-1) ?? "").replace(CODE_FILE, "");
	const category = own.at(-2);
	return category ? `${category}.${name}` : name;
}

/**
 * Whether a script or a data source is the one that a dotted name means: its own name, with the folders above it, is the
 * whole of the name. A category may have dots of its own, `src/Rain.Days/DaySum.ssl` is `Rain.Days.DaySum`, so the name is
 * never taken apart at its dots to look for it. `Days.DaySum` is not that one: a category is meant whole.
 */
export function isNamed(path: string, name: string): boolean {
	const want = name.trim().replace(/[\\/]+/g, ".").replace(/^\.+|\.+$/g, "").toLowerCase();
	if (!want) return false;
	let own = "";
	for (const part of path.replace(/\\/g, "/").replace(CODE_FILE, "").toLowerCase().split("/").filter(Boolean).reverse()) {
		own = own ? `${part}.${own}` : part;
		if (own.length >= want.length) return own === want;
	}
	return false;
}

/** How another script calls it, as it is written. A method is called on an object of its class. */
export function callFrom(rel: string, procedure: string, kind: "procedure" | "method" = "procedure", codeFolder = ""): string {
	const script = scriptCallName(rel, codeFolder);
	return kind === "method" ? `CreateUdObject("${script}", {...}):${procedure}(...)` : `ExecFunction("${script}.${procedure}", {...})`;
}

/** How a data source is run. */
export const runDataSource = (rel: string, codeFolder = "") => `RunDS("${scriptCallName(rel, codeFolder)}")`;

export type Moved = { from: string; to: string };
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The search for texts that end behind one of these categories, `"Meters."`: the rest of the name is put to it when the
 * script runs, or it is no name at all. Which of the two only a reader can say, so nothing is put in its place.
 */
export const begunNames = (categories: readonly string[]) => `\\b${categories.length === 1 ? literal(categories[0]!) : `(${categories.map(literal).join("|")})`}\\.["'\\]]`;

/**
 * The search for the calls that files left behind when they got another name or category, and what goes in their place.
 * `moved` has the names they are called by. SSL does not look at the case, so a name that changed in that alone still
 * works. Without `replacement` there is none that is right for all of them.
 */
export function callsLeft(moved: readonly Moved[]): { query: string; regex: boolean; replacement?: string } | null {
	const names = moved.filter(({ from, to }) => from.includes(".") && from.toLowerCase() !== to.toLowerCase());
	if (names.length < 2) return names[0] ? { query: names[0].from, regex: false, replacement: names[0].to } : null;
	// These are scripts, so what stands before the last dot is the category, with the dots of its own.
	const parts = (name: string) => [name.slice(0, name.lastIndexOf(".")), name.slice(name.lastIndexOf(".") + 1)] as const;
	const [was, is] = [parts(names[0]!.from)[0], parts(names[0]!.to)[0]];
	// A folder that is a category, or several files that went into another one.
	const together = names.every(({ from, to }) => parts(from)[0] === was && parts(to)[0] === is && parts(from)[1] === parts(to)[1]);
	return together
		? { query: `${literal(was)}\\.(${names.map(({ from }) => literal(parts(from)[1])).join("|")})`, regex: true, replacement: `${is}.$1` }
		: { query: names.map(({ from }) => literal(from)).join("|"), regex: true };
}
