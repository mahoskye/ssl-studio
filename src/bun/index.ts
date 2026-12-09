// The desktop app: one or more Electrobun windows, each with its own backend over Electrobun's RPC.
//
//   hutch run start [folder | workspace.ssl-workspace ...]
import type { ElectrobunEvent, ElectrobunRPCSchema, RPCSchema } from "electrobun/main";
import type { BackendEvents } from "../shared/protocol";
import { homedir } from "node:os";

// Isolated subprocess mode for Local SQL Data Source runs in packaged desktop builds (ADR 0055).
// Checked before importing Electrobun/GUI modules so worker runs never touch windowing or RPC.
if (process.argv.includes("--local-sql-worker")) {
	const { runLocalSqlWorkerFromStdin } = await import("./localSqlWorker");
	await runLocalSqlWorkerFromStdin();
	process.exit(0);
}

const [{ default: Electrobun, BrowserView, BrowserWindow, Screen, Utils }, { createBackend, dispatch }, { MultiWindowCoordinator }, { fitWindow }] = await Promise.all([
	import("electrobun/main"),
	import("./backend"),
	import("./multiWindow"),
	import("./window"),
]);

type Schema = {
	bun: RPCSchema<{ requests: { invoke: { params: { method: string; args: unknown[] }; response: unknown } }; messages: {} }>;
	webview: RPCSchema<{ requests: {}; messages: { event: { event: keyof BackendEvents; payload: unknown } } }>;
} & ElectrobunRPCSchema;

const cliTargets = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const initialTarget = cliTargets.length > 1 ? cliTargets : (cliTargets[0] ?? process.env.SSL_STUDIO_FOLDER);

type ManagedWindow = {
	window: InstanceType<typeof BrowserWindow>;
	backend: ReturnType<typeof createBackend>;
	mayClose: () => boolean;
	closeWindow: () => void;
	disposeOnce: () => void;
};

const coordinator = new MultiWindowCoordinator<ManagedWindow>(() => Utils.quit());

function disposeAllWindows() {
	coordinator.disposeAll();
}

function spawnWindow(target?: string | string[]) {
	let rpcReady = false;
	let windowRef: InstanceType<typeof BrowserWindow> | null = null;
	let entryRef: ManagedWindow | null = null;

	const backend = createBackend(
		{
			app: "0.1.0",
			kind: "app",
			quit: () => {
				if (entryRef) coordinator.requestWindowQuit(entryRef);
				else Utils.quit();
			},
			newWindow: async (nextTarget) => {
				spawnWindow(nextTarget);
				return true;
			},
			emit: (event, payload) => {
				if (!rpcReady) return;
				// Each desktop window owns an isolated backend instance; skip echoing its own settings/customizations mutations back to itself.
				if (event === "settingsChanged" || event === "customizationsChanged") return;
				try {
					rpc.send.event({ event, payload });
				} catch {
					// Transport not ready or already torn down.
				}
			},
			pick: async (kind, types) => {
				const paths = await Utils.openFileDialog({
					startingFolder: homedir(),
					canChooseFiles: kind === "file",
					canChooseDirectory: kind === "folder",
					allowsMultipleSelection: false,
					allowedFileTypes: types ?? (kind === "file" ? "json,jsonc" : "*"),
				});
				return paths.find((p) => p) ?? null;
			},
			trash: async (path) => {
				if (!Utils.moveToTrash(path)) throw new Error(`Could not move ${path} to Trash.`);
			},
			clipboard: (text) => Utils.clipboardWriteText(text),
		},
		target,
	);

	const rpc = BrowserView.defineRPC<Schema>({
		maxRequestTime: Infinity,
		handlers: {
			requests: {
				// Not "call": the request proxy is a function, and .call is Function.prototype.call.
				invoke: async (params: unknown) => {
					const { method, args } = params as { method: string; args: unknown[] };
					try {
						return await dispatch(backend.api, method, args);
					} catch (err) {
						throw err instanceof Error ? err : new Error(String(err));
					}
				},
			},
		},
	});

	const workArea = Screen.getPrimaryDisplay().workArea;
	const baseFrame = fitWindow(workArea);
	const cascade = (coordinator.size % 6) * 26;
	const frame = {
		...baseFrame,
		x: Math.min(baseFrame.x + cascade, Math.max(workArea.x, workArea.x + workArea.width - baseFrame.width)),
		y: Math.min(baseFrame.y + cascade, Math.max(workArea.y, workArea.y + workArea.height - baseFrame.height)),
	};

	const window = new BrowserWindow({
		title: "SSL Studio",
		url: "views://main/index.html",
		rpc,
		frame,
	});
	windowRef = window;
	rpcReady = true;

	let disposed = false;
	const disposeOnce = () => {
		if (disposed) return;
		disposed = true;
		rpcReady = false;
		if (entryRef) coordinator.unregister(entryRef);
		backend.dispose();
	};
	const entry: ManagedWindow = {
		window,
		backend,
		mayClose: () => backend.mayClose(),
		closeWindow: () => windowRef?.close(),
		disposeOnce,
	};
	entryRef = entry;
	coordinator.register(entry);

	// Electrobun asks before a window closes, and takes no for an answer: with
	// unsaved edits the window stays for the moment it takes the view to have
	// their text kept, and the view then closes the window. Nothing is asked (ADR 0042).
	window.on("will-close", (event: unknown) => {
		if (!backend.mayClose()) (event as { response?: { allow: boolean } }).response = { allow: false };
	});

	window.on("close", () => {
		disposeOnce();
	});

	return entry;
}

// Cmd+Q / Dock Quit / Utils.quit() also have unsaved work kept first across every open window.
Electrobun.events.on("before-quit", (event: ElectrobunEvent<{}, { allow: boolean }>) => {
	if (!coordinator.beforeQuit()) {
		event.response = { allow: false };
	}
});

process.on("exit", disposeAllWindows);

spawnWindow(initialTarget);
