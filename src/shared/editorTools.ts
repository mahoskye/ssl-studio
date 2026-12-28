// The tools the chat's agent works with (ADR 0076). opencode takes them from a server the app runs (src/bun/editorTools.ts),
// and the window carries them out on the text in the editors (src/view/agent/editorTools.ts).

/** What opencode puts before each tool's name. */
export const EDITOR_SERVER = "editor";

const text = (description: string) => ({ type: "string", description });
const line = (description: string) => ({ type: "integer", description });
const PATH = text("Path in the project, as src/STOCK/Reorder.ssl");
const tool = <N extends string>(name: N, description: string, properties: Record<string, unknown>, optional: string[] = []) => ({
	name,
	description,
	inputSchema: { type: "object", properties, required: Object.keys(properties).filter((key) => !optional.includes(key)) },
});

export const EDITOR_TOOLS = [
	tool("read", "Read a file as it is in the editor, edits that are not saved included. Each line comes with its number and a tab, which are not part of the text.", { path: PATH, from: line("First line, to read a part"), to: line("Last line") }, ["from", "to"]),
	tool("search", "Find a text in the files of the project, whatever its case. Gives the path, line number and text of each line that has it, and the files that have it in their name. Use it to see who calls a script, or which files name a table.", { text: text("What to look for: plain text, not a pattern") }),
	tool("reference", "Look SSL up in the reference: a built-in function, class, keyword or operator by its name, or what it is for. Use it before you write a call you are not sure of. Search looks in the project only, and has none of this.", { text: text("A name as ExecFunction, several with commas between, or a word or two on what it is for, as transaction") }),
	tool("edit", "Change a file: one passage gives way to another. The passage must stand in the file exactly once, so bring the lines around it where it would not. Make one edit for each place that changes. The answer says what is wrong since: by the language server, and by the tables the project describes.", {
		path: PATH,
		old_text: text("The passage as it stands now, whole lines, without line numbers"),
		new_text: text("What comes in its place"),
	}),
	tool("create", "Make a new file, or write one anew: one that you made, or one of which you have read every line in this turn. For a change of a part use edit. The answer says what is wrong in it: by the language server, and by the tables the project describes.", { path: PATH, text: text("The whole text of the file") }),
	tool("check", "Ask what is wrong in a file: by the language server, and by the tables the project describes.", { path: PATH }),
] as const;

export type EditorToolName = (typeof EDITOR_TOOLS)[number]["name"];
export type EditorCall = { id: string; name: EditorToolName; args: Record<string, unknown>; /** The session whose turn asked. */ sessionID?: string };
/** `later`: it can be asked for again as it is, for only the moment was wrong. */
export type EditorAnswer = { text: string; failed?: boolean; later?: boolean };
/** How long a call is waited for, in milliseconds: longer than a check of a large script takes. A window that is gone answers nothing. */
export const ANSWER_MS = 60_000;

/** Those that change nothing: all that an agent which only reads is given. */
export const READING_EDITOR_TOOLS: readonly EditorToolName[] = ["read", "search", "reference", "check"];
export const isEditorTool = (name: unknown): boolean => typeof name === "string" && name.startsWith(`${EDITOR_SERVER}_`);
