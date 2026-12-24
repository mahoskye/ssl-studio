type Rule = { action: string; effect: string };

/** What a tool may do in a session with these rules, as opencode reads them: the last one that matches decides. */
export function effectOf(rules: readonly Rule[], action: string): string | undefined {
	return rules.findLast((rule) => rule.action === "*" || rule.action === action)?.effect;
}

/** Tools of opencode 2.6.7 that act or may bill. */
export const ACTING_TOOLS = ["generate_image", "generate_video", "automation_create", "opencode_session_create", "opencode_session_prompt", "opencode_worktree_create", "classify"];
