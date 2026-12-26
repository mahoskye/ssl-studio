import type { GitFile } from "../../shared/gitStatus";

/**
 * Of the files the agent changed, those that were staged or committed whole since git was last asked: who puts a change
 * into a commit has decided to keep it, as in VS Code (ADR 0088). Told by what git said before and says now, and not by
 * the state alone: git does not list a file that it ignores, or one that was changed a moment ago. Staged in part is not
 * decided, and neither is what is staged while something of it is changed again.
 */
export function keptByGit(changed: readonly string[], before: readonly GitFile[], now: readonly GitFile[]): string[] {
	const open = new Set(before.filter((file) => file.unstaged && file.unstaged !== "conflict").map((file) => file.path));
	const still = new Set(now.filter((file) => file.unstaged).map((file) => file.path));
	return changed.filter((path) => open.has(path) && !still.has(path));
}
