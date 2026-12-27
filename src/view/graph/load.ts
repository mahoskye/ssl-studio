// Collects graph mode's input from the language server.
import { monaco } from "../editor/monaco";
import { session } from "../lsp/session";
import { backend } from "../backend";
import { fromCallGraph, type Graph } from "./model";

function throwIfAborted(signal?: AbortSignal) {
	if (signal?.aborted) {
		throw signal.reason ?? Object.assign(new Error("Aborted"), { name: "AbortError" });
	}
}

/** How long the picture waits for a server that is still reading the project. A project of 10,000 scripts takes it some 15 s. */
const INDEXING_MS = 30_000;

/** Sleeps, and wakes at once when the reader has gone. */
const pause = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((done) => {
		const timer = setTimeout(done, ms);
		signal?.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
	});

/**
 * The calls of the whole project. While the server is still reading it, calls into what it has not read yet come as
 * "not resolved", which is not so: they are asked for again until it is done, and `progress` says what is waited for.
 */
export async function loadGraph(progress: (says: string) => void, signal?: AbortSignal, most = INDEXING_MS): Promise<Graph & { truncated: boolean }> {
	throwIfAborted(signal);
	await session.waitReady();
	throwIfAborted(signal);
	// Every node and every call names its file: thousands of times the same few hundred.
	const paths = new Map<string, string>();
	const toPath = (uri: string) => paths.get(uri) ?? (paths.set(uri, monaco.Uri.parse(uri).fsPath), paths.get(uri)!);
	const scratch = (path: string) => /[\\/]\.ssl-studio[\\/]/.test(path);
	// One request (L2): data sources, :INCLUDEs and unresolved targets too.
	let result = await session.request("ssl/callGraph", {});
	throwIfAborted(signal);
	const until = Date.now() + most;
	for (let wait = 250; result?.indexing && Date.now() < until; wait = Math.min(wait * 2, 2000)) {
		const read = (result.nodes ?? []).filter((n: any) => n.kind === "script").length;
		progress(`The language server is still reading the project: ${read} ${read === 1 ? "script" : "scripts"} so far…`);
		await pause(wait, signal);
		throwIfAborted(signal);
		result = await session.request("ssl/callGraph", {});
		throwIfAborted(signal);
	}
	const scriptPaths = (result?.nodes ?? []).filter((n: any) => n.kind === "script" && n.location?.uri).map((n: any) => toPath(n.location.uri)).filter((path: string) => !scratch(path));
	const sizes = new Map(Object.entries(await backend.sizes(scriptPaths).catch(() => ({}))));
	throwIfAborted(signal);
	// Calls and class relations alike are the server's (L2, L4): nothing of a file is read here.
	const graph = fromCallGraph({ nodes: result?.nodes ?? [], edges: result?.edges ?? [] }, toPath, sizes, scratch);
	// Still not done after all that time: what there is, said to be incomplete.
	return { ...graph, truncated: Boolean(result?.indexing) };
}
