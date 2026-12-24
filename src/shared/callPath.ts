// The name other scripts call a file by. STARLIMS files a script under a category, and a project keeps each
// category as a folder: `src/DueDates/DueRules.ssl` is called as `DueDates.DueRules`. The language server names a
// script without its category, so a call written from its name alone was not one that runs (ADR 0073).

const CODE_ENDING = /\.(ssl|srvscr|ds)(\.txt)?$/i;

/** `Category.Script` for a code file, from its path in the project and the folder the project keeps its code in. */
export function scriptCallName(rel: string, codeFolder = ""): string {
	const parts = rel.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
	const code = codeFolder.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
	const inCode = code.length > 0 && parts.length > code.length && code.every((p, i) => p.toLowerCase() === parts[i]!.toLowerCase());
	const own = inCode ? parts.slice(code.length) : parts;
	const name = (own.at(-1) ?? "").replace(CODE_ENDING, "");
	const category = own.at(-2);
	return category ? `${category}.${name}` : name;
}

/** How another script calls it, as it is written. A method is called on an object of its class. */
export function callFrom(rel: string, procedure: string, kind: "procedure" | "method" = "procedure", codeFolder = ""): string {
	const script = scriptCallName(rel, codeFolder);
	return kind === "method" ? `CreateUdObject("${script}", {...}):${procedure}(...)` : `ExecFunction("${script}.${procedure}", {...})`;
}

/** How a data source is run. */
export const runDataSource = (rel: string, codeFolder = "") => `RunDS("${scriptCallName(rel, codeFolder)}")`;
