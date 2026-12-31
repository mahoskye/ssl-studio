// The desktop app: one or more Electrobun windows, each with its own backend over Electrobun's RPC.
//
//   hutch run start [folder | workspace.ssl-workspace ...]
import { systemFileClipboard } from "./fileClipboard";
import type { ElectrobunEvent, ElectrobunRPCSchema, RPCSchema } from "electrobun/main";
import type { BackendEvents } from "../shared/protocol";
import { FIRST_LOOK_SCRIPT } from "../shared/firstLook";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Isolated subprocess mode for Local SQL Data Source runs in packaged desktop builds (ADR 0055).
// Checked before importing Electrobun/GUI modules so worker runs never touch windowing or RPC.
if (process.argv.includes("--local-sql-worker")) {
	const { runLocalSqlWorkerFromStdin } = await import("./localSqlWorker");
	await runLocalSqlWorkerFromStdin();
	process.exit(0);
}

const [{ default: Electrobun, BrowserView, BrowserWindow, Screen, Utils }, { broughtToFront, createBackend, dispatch }, { MultiWindowCoordinator }, { fitWindow, frameAsLeft, readLeftWindow, readWindowColour, rememberWindow }, { recent }, { handKeyboardToPage, openInColour, windowsWindowing }, { handKeyboardToGtkPage, linuxGtk }, { macCocoa, titleLater }] = await Promise.all([
	import("electrobun/main"),
	import("./backend"),
	import("./multiWindow"),
	import("./window"),
	import("./settings"),
	import("./windowsWindow"),
	import("./linuxWindow"),
	import("./macWindow"),
]);
// Without it the app works, and wants a click before it takes keys: never a reason not to start.
const windowing = await windowsWindowing().catch(() => null);
// Without it the framework sets a title, and everything waits until that is done.
const cocoa = await macCocoa().catch(() => null);
// Looked for when the first page is there, and not while GTK itself is starting on its own thread.
let gtk: ReturnType<typeof linuxGtk> | undefined;

type Schema = {
	bun: RPCSchema<{ requests: { invoke: { params: { method: string; args: unknown[] }; response: unknown } }; messages: {} }>;
	webview: RPCSchema<{ requests: {}; messages: { event: { event: keyof BackendEvents; payload: unknown } } }>;
} & ElectrobunRPCSchema;

const letFront = () => {
	try {
		windowing?.letFront();
	} catch {
		// The other window then lights up in the taskbar instead.
	}
};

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
	let called = false;
	let named = false;
	let longestTitle = 0;
	const handKeyboard = () => {
		try {
			if (windowing) handKeyboardToPage(windowing);
		} catch {
			// The window went away meanwhile.
		}
		gtk ??= linuxGtk().catch(() => null);
		// Without it a click gives the page the keyboard, as it did before.
		void gtk.then((on) => on && handKeyboardToGtkPage(on, Number(windowRef?.ptr ?? 0))).catch(() => {});
	};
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
				if (!(nextTarget && (await broughtToFront(nextTarget, letFront)))) spawnWindow(nextTarget);
				return true;
			},
			toFront: () => {
				if (!windowRef) return;
				if (windowRef.isMinimized()) windowRef.unminimize();
				windowRef.activate();
			},
			letFront,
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
				// The next project is most often beside the last one.
				const [last] = kind === "folder" ? await recent().catch(() => []) : [];
				const paths = await Utils.openFileDialog({
					startingFolder: last ? dirname(last) : homedir(),
					canChooseFiles: kind === "file",
					canChooseDirectory: kind === "folder",
					allowsMultipleSelection: false,
					allowedFileTypes: types ?? (kind === "file" ? "json,jsonc" : "*"),
				});
				return paths.find((p) => p) ?? null;
			},
			trash: async (path) => {
				if (!Utils.moveToTrash(path)) throw new Error(`Could not move ${path} to the ${process.platform === "win32" ? "Recycle Bin" : "trash"}.`);
			},
			clipboard: (text) => Utils.clipboardWriteText(text),
			clipboardText: () => Utils.clipboardReadText(),
			files: systemFileClipboard(),
			title: (text) => {
				const from = performance.now();
				if (!cocoa) windowRef?.setTitle(text);
				else titleLater(cocoa, Number(windowRef?.ptr ?? 0), text);
				longestTitle = Math.max(longestTitle, Math.round(performance.now() - from));
				// And once more when the folder is there.
				if (!named) handKeyboard();
				named = true;
			},
			titleNow: () => ({ longestMs: longestTitle, ...(process.platform === "darwin" ? { shown: cocoa && windowRef?.ptr ? cocoa.title(Number(windowRef.ptr)) : "" } : {}) }),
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
					// The page is there from its first call on. The window had the keyboard before it was.
					if (!called) handKeyboard();
					called = true;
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
	const left = frameAsLeft(readLeftWindow(), Screen.getAllDisplays().map((each) => each.workArea));
	const baseFrame = left?.frame ?? fitWindow(workArea);
	const cascade = (coordinator.size % 6) * 26;
	const frame = left
		? { ...baseFrame, x: baseFrame.x + cascade, y: baseFrame.y + cascade }
		: {
				...baseFrame,
				x: Math.min(baseFrame.x + cascade, Math.max(workArea.x, workArea.x + workArea.width - baseFrame.width)),
				y: Math.min(baseFrame.y + cascade, Math.max(workArea.y, workArea.y + workArea.height - baseFrame.height)),
			};

	const window = openInColour(windowing, readWindowColour(), () => new BrowserWindow({
		title: "SSL Studio",
		url: "views://main/index.html",
		preload: FIRST_LOOK_SCRIPT,
		rpc,
		frame,
	}));
	windowRef = window;
	rpcReady = true;
	// A second window is given its own place, and only the first is put back full screen.
	if (left?.maximized && !cascade) window.maximize();
	const kept = rememberWindow(window, { frame, maximized: Boolean(left?.maximized) });
	window.on("resize", kept.changed);
	window.on("move", kept.changed);

	let disposed = false;
	const disposeOnce = () => {
		if (disposed) return;
		disposed = true;
		rpcReady = false;
		kept.stop();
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

	if (windowing) {
		window.on("focus", handKeyboard);
		windowing.dress(join(dirname(process.execPath), "..", "Resources", "app.ico"));
	}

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

// Started with a folder that a window has open: that window comes to the front, and no second one opens (ADR 0072).
if (initialTarget?.length && (await broughtToFront(initialTarget, letFront))) Utils.quit();
else spawnWindow(initialTarget);
