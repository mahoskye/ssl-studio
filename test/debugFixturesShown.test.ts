// The files listed and ticked under SQL Fixtures are the files a run is given (ADR 0113).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import type { DebugBackendKind, DebugLaunchRequest } from "../src/shared/debugProtocol";
import { connectTestRpc, disconnectTestRpc, first, resetAll, setState, state, until } from "./viewWithFakeServer";
import { allAnswered } from "./late";

const store = await import("../src/view/debug/store");
const { DebugPanel } = await import("../src/view/panels/Debug");

const FILES: Record<string, string[]> = { "/ws/schema": ["tables.sql", "wells.sql"], "/ws/schema/database": ["gauges.sql", "seed.sql"] };
const [TABLES, WELLS, GAUGES, SEED] = ["/ws/schema/tables.sql", "/ws/schema/wells.sql", "/ws/schema/database/gauges.sql", "/ws/schema/database/seed.sql"] as const;
const launched: DebugLaunchRequest[] = [];
let stop = () => {};
beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
afterEach(() => {
	stop();
	delete (globalThis as any).__sslCaptureJsx;
	store.setDebug((s) => void ((s.backendChoice = null), (s.pinnedTarget = null), (s.selectedFixtures = null)));
	setState((s) => void (s.workspace = null));
	flush();
	resetAll();
});

/** The panel for a backend, once it has read what there is in the schema folder. */
async function panelFor(backend: DebugBackendKind) {
	resetAll();
	launched.length = 0;
	first.answers = (method, args) => {
		if (method === "list") {
			const dir = String(args[0]);
			const inside = dir === "/ws/schema" ? [{ path: "/ws/schema/database", name: "database", kind: "dir" }] : [];
			return [...inside, ...(FILES[dir] ?? []).map((name) => ({ path: `${dir}/${name}`, name, kind: "file" }))];
		}
		if (method === "debugLaunch") return launched.push(args[0] as DebugLaunchRequest), { sessionId: "run", phase: "stopped", backend, targetPath: null, targetKind: null, frames: [] };
		return undefined;
	};
	setState((s) => {
		s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		s.settings.debugAdapterCommand = "my-adapter";
	});
	store.setDebug((s) => void ((s.backendChoice = backend), (s.pinnedTarget = "/ws/src/levels.sql")));
	flush();
	(globalThis as any).__sslCaptureJsx = true;
	const find = (node: any, is: (props: any) => boolean): any => (Array.isArray(node) ? node.map((each) => find(each, is)).find(Boolean) : node?.props && (is(node.props) ? node.props : find(node.props.children, is)));
	let panel: any;
	stop = createRoot((dispose) => ((panel = DebugPanel()), dispose));
	flush();
	await allAnswered();
	flush();
	const row = (file: string, is: (props: any) => boolean) => {
		// The list was empty when the panel was drawn here, so its row is asked for by the file.
		const list = find(panel, (props) => Array.isArray(props.each) && String(props.children).includes("debug-fixture-row"));
		return find(createRoot((dispose) => { const drawn = list.children(file); return dispose(), drawn; }), is);
	};
	const box = (file: string) => row(file, (props) => props.type === "checkbox");
	return {
		/** The files that are listed with a tick. */
		ticked: () => store.fixturesFor(backend, [TABLES, WELLS, GAUGES, SEED]).filter((file) => box(file).checked),
		called: (file: string) => row(file, (props) => props.title !== undefined).children,
		tick: (file: string) => (box(file).onChange(), flush()),
		run: async () => {
			find(panel, (props) => props.class === "debug-run-btn").onClick();
			await until(() => launched.length > 0);
			// Until the panel has its answer the run is under way, and another one is not begun.
			await allAnswered();
			// Without a word about files the backend takes its own: of a debug adapter those of `database`, of a local run all.
			return launched.at(-1)!.fixtures;
		},
	};
}

test("with a debug adapter those in a database folder are listed, and one unticked leaves the others of that folder", async () => {
	const panel = await panelFor("dap-stdio");
	expect(panel.ticked()).toEqual([GAUGES, SEED]);
	panel.tick(SEED);
	expect(panel.ticked()).toEqual([GAUGES]);
	expect(await panel.run()).toEqual([GAUGES]);
	// What is ticked for a local run stays as it was.
	expect(snapshot(store.debug).selectedFixtures).toEqual([GAUGES, TABLES, WELLS]);
	panel.tick(SEED);
	expect(snapshot(store.debug).selectedFixtures).toBeNull();
});

test("two files of one name are told apart by where they lie", async () => {
	const other = "/ws/schema/database/tables.sql";
	FILES["/ws/schema/database"]!.push("tables.sql");
	try {
		const panel = await panelFor("local-sql");
		expect([TABLES, other, WELLS].map(panel.called)).toEqual(["schema/tables.sql", "schema/database/tables.sql", "wells.sql"]);
	} finally {
		FILES["/ws/schema/database"]!.pop();
	}
});

test("a choice made for a local run is a debug adapter's too, without the files that it is not given", async () => {
	const local = await panelFor("local-sql");
	expect(local.ticked()).toEqual([TABLES, WELLS, GAUGES, SEED]);
	local.tick(TABLES);
	local.tick(GAUGES);
	expect(await local.run()).toEqual([WELLS, SEED]);
	stop();
	const adapter = await panelFor("dap-stdio");
	expect(adapter.ticked()).toEqual([SEED]);
	expect(await adapter.run()).toEqual([SEED]);
	// Also when it is run without the panel.
	launched.length = 0;
	await store.launchDebug({ path: "/ws/src/levels.sql", targetKind: "sql", backend: "dap-stdio", parameters: [] });
	expect(launched.at(-1)!.fixtures).toEqual([SEED]);
	expect(snapshot(state).workspace?.root).toBe("/ws");
});
