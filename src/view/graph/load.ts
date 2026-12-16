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

export async function loadGraph(progress: (done: number, total: number) => void, signal?: AbortSignal): Promise<Graph & { truncated: boolean }> {
	throwIfAborted(signal);
	await session.waitReady();
	throwIfAborted(signal);
	const toPath = (uri: string) => monaco.Uri.parse(uri).fsPath;
	const scratch = (path: string) => /[\\/]\.ssl-studio[\\/]/.test(path);
	// One request (L2): data sources, :INCLUDEs and unresolved targets too.
	progress(0, 1);
	const result = await session.request("ssl/callGraph", {});
	throwIfAborted(signal);
	progress(1, 1);
	const scriptPaths = (result?.nodes ?? []).filter((n: any) => n.kind === "script" && n.location?.uri).map((n: any) => toPath(n.location.uri)).filter((path: string) => !scratch(path));
	const sizes = new Map(Object.entries(await backend.sizes(scriptPaths).catch(() => ({}))));
	throwIfAborted(signal);
	// Calls and class relations alike are the server's (L2, L4): nothing of a file is read here.
	const graph = fromCallGraph({ nodes: result?.nodes ?? [], edges: result?.edges ?? [] }, toPath, sizes, scratch);
	// While the server is still indexing, calls into unindexed files show as unresolved.
	return { ...graph, truncated: Boolean(result?.indexing) };
}
