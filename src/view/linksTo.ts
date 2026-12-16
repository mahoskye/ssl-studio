// What links to a file or a folder. The backend finds the places. In an SSL file it gives every path that leads there,
// since it has no language server to ask which of them stand in a comment; those that do not are dropped here
// (ADR 0003). Every part of the view asks this, and never `backend.linksTo`.
import { languageFor } from "../shared/languages";
import type { LinkTo } from "../shared/protocol";
import { backend } from "./backend";
import { commentsIn, type InComment } from "./lsp/facts";

/** So many SSL files are read and asked about at a time. */
const AT_ONCE = 8;

/** A place in an SSL file, which is a link only if it is in a comment. */
export const isSslPlace = (link: LinkTo) => link.kind === "code" && languageFor(link.path) === "ssl";

export async function linksTo(path: string): Promise<LinkTo[]> {
	const links = await backend.linksTo(path);
	const files = [...new Set(links.filter(isSslPlace).map((link) => link.path))];
	if (!files.length) return links;
	const comments = new Map<string, InComment>();
	for (let i = 0; i < files.length; i += AT_ONCE) {
		await Promise.all(
			files.slice(i, i + AT_ONCE).map(async (file) => {
				// The text on disk, as the backend read it: an open document may have edits that moved its lines.
				const read = await backend.read(file).catch(() => null);
				if (read && !read.binary) comments.set(file, await commentsIn(read.text, file));
			}),
		);
	}
	return links.filter((link) => !isSslPlace(link) || comments.get(link.path)?.(link.line, link.column, link.href.length));
}
