// The releases a document is for. A ticket can be for more than one: what is mended in the version that runs goes into
// the next one as well, and stands in its papers as "6.3.1, 6.5.0".

/** The releases that the field names, each once, in its own spelling. */
export function releasesOf(value: string | undefined): string[] {
	const out = new Map<string, string>();
	for (const part of (value ?? "").split(/[,;]/)) {
		const name = part.trim();
		if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), name);
	}
	return [...out.values()];
}

/** Whether the field names the release. */
export const isForRelease = (value: string | undefined, release: string): boolean =>
	releasesOf(value).some((name) => name.toLowerCase() === release.trim().toLowerCase());

/** Every release that one of the fields names, once, in the order of their numbers. */
export const allReleases = (values: readonly (string | undefined)[]): string[] =>
	releasesOf(values.filter(Boolean).join(",")).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

/** The one release that all the fields that name any have in common. */
export function sharedRelease(values: readonly (string | undefined)[]): string | undefined {
	const named = values.filter((value) => releasesOf(value).length);
	const common = allReleases(named).filter((release) => named.every((value) => isForRelease(value, release)));
	return common.length === 1 ? common[0] : undefined;
}
