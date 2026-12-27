// The releases a document is for. A ticket can be for more than one: what is mended in the version that runs goes into
// the next one as well, and stands in its papers as "6.3.1, 6.5.0". Names that a comma does not tell apart from one name
// with a comma in it have a semicolon between them: "Spring 2026; Summer 2026".

/** Each name once, in the spelling it has first. */
function once(names: readonly string[]): string[] {
	const out = new Map<string, string>();
	for (const name of names) if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), name);
	return [...out.values()];
}

/** What a name has before its number: "" of 6.3.1 and of v6.3.1, "r" of R7. Null for a name without one. */
const beforeNumber = (name: string) => /^\D*(?=\d)/.exec(name)?.[0].toLowerCase().replace(/^v$/, "") ?? null;

/**
 * The releases that the field names, each once, in its own spelling. With commas they are more than one only where all
 * of them are numbered alike: "Spring 2026, second drop" and "Release 6, patch 2" are the names of one.
 */
export function releasesOf(value: string | undefined): string[] {
	const parts = (value ?? "").split(";");
	const apart = (part: string) => {
		const names = part.split(",").map((name) => name.trim()).filter(Boolean);
		const first = beforeNumber(names[0] ?? "");
		return names.length < 2 || (first !== null && names.every((name) => beforeNumber(name) === first)) ? names : [part.trim()];
	};
	return once(parts.flatMap(apart));
}

/** The field for a document that is for these releases: `releasesOf` finds them all in it again. */
export function releaseField(releases: readonly string[]): string {
	const said = releases.join(", ");
	return releasesOf(said).length === releases.length ? said : releases.join("; ");
}

const byNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** Whether the field names the release. */
export const isForRelease = (value: string | undefined, release: string): boolean =>
	releasesOf(value).some((name) => name.toLowerCase() === release.trim().toLowerCase());

/** Every release that one of the fields names, once, in the order of their numbers. */
export const allReleases = (values: readonly (string | undefined)[]): string[] =>
	once(values.flatMap(releasesOf)).sort(byNumber);

/** The one release that all the fields that name any have in common. */
export function sharedRelease(values: readonly (string | undefined)[]): string | undefined {
	const named = values.filter((value) => releasesOf(value).length);
	const common = allReleases(named).filter((release) => named.every((value) => isForRelease(value, release)));
	return common.length === 1 ? common[0] : undefined;
}
