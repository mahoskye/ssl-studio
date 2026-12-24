// Whether the developer of a day kept to the rules: looks through what the agent that played it did, for a way in that
// is not the screen. A day where the developer read the checks, the record or the source says nothing about the app.
//
//   bun tools/workday/honest.ts <day's folder> <transcript of the agent, .jsonl>
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

type Use = { tool: string; what: string };

/** What an agent did, out of its transcript: each use of a tool, with the text that says on what. */
export function usesIn(transcript: string): Use[] {
	const out: Use[] = [];
	for (const line of transcript.split("\n")) {
		if (!line.trim()) continue;
		let entry: any;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		const content = entry?.message?.content;
		if (!Array.isArray(content)) continue;
		for (const part of content) if (part?.type === "tool_use") out.push({ tool: String(part.name), what: String(part.input?.command ?? part.input?.file_path ?? JSON.stringify(part.input ?? {})) });
	}
	return out;
}

const DOCUMENTS = ["UI-DESIGN.md", "WORKING-DOCUMENTS.md", "PLANNING-MODE.md", "AGENT-INTEGRATION.md"];
/** What a shell line may hold beside the `day` command: cutting its answer to size, and waiting. */
const HARMLESS = /^(?:head|tail|grep|sed(?! -i)|date$|cat > |sleep|echo|true|cut|wc|cd|for|do|done|then|fi|if|while|D=|DAY=|[A-Za-z_]+=)/;

/** A path with one kind of slash: Windows gives both. What is no path keeps its backslash, such as the `\|` of a grep. */
const slashed = (text: string) => text.replace(/\\(?=[\w.])/g, "/");

/** The uses that are no part of a day. */
export function outside(uses: Use[], folder: string, knows: string): Use[] {
	const at = slashed(folder);
	const day = `${at}/day`;
	return uses.filter(({ tool, what }) => {
		if (tool === "Read") {
			const path = slashed(what);
			return !(path === `${at}/brief.md` || path.startsWith(`${at}/log/shots/`) || (knows === "old-hand" && DOCUMENTS.includes(basename(path)) && path.includes("/docs/")));
		}
		// Its last word to whoever sent it.
		if (tool === "SubagentHandback") return false;
		if (tool !== "Bash") return true;
		// The words given to `day` are the developer's own text, and may name any path: only what is run counts.
		const bare = what.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2\b/g, " ").replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (text) => (slashed(text).includes(day) ? day : '""'));
		return slashed(bare).split(/&&|\|\||[;|\n]/).map((part) => part.trim()).filter(Boolean).some((part) => !(part.startsWith(day) || /^\$\{?\w+\}?(\s|$)/.test(part) || part.startsWith("./day ") || HARMLESS.test(part)) || part.includes(`${at}/log`) || /tools\/workday/.test(part));
	});
}

if (import.meta.main) {
	const folder = resolve(process.argv[2] ?? "");
	const uses = usesIn(readFileSync(process.argv[3]!, "utf8"));
	const { knows = "newcomer" } = JSON.parse(readFileSync(join(folder, "log/day.json"), "utf8"));
	const wrong = outside(uses, folder, knows);
	console.log(`${uses.length} uses of a tool, ${wrong.length} that are no part of a day.`);
	for (const use of wrong.slice(0, 40)) console.log(`- ${use.tool}: ${use.what.replace(/\s+/g, " ").slice(0, 300)}`);
	process.exit(wrong.length ? 1 : 0);
}
