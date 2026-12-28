// Deterministic regression, pairwise, contract, and state-machine assurance tests
// for Multi-Root Workspaces (docs/features/multi-root-workspaces.md, ADR 0056).
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { BackendEvents } from "../src/shared/protocol";
import { resolvePath } from "../src/shared/paths";
import {
	folderForPath,
	isAbsolutePath,
	isPathInReadOnlyFolder,
	parseWorkspaceFile,
	readOnlyFolderForPath,
	resolveWorkspaceFolderPath,
	sameWorkspaceId,
	serializeWorkspaceFile,
	pathInWorkspace,
} from "../src/shared/workspaceFile";
import {
	parseSettingsQuery,
	SETTINGS_SCHEMA_MAP,
	settingMatchesQuery,
	settingScopeNote,
} from "../src/shared/settingsSchema";
import { createBackend, type Host } from "../src/bun/backend";
import { DebugStateStore } from "../src/bun/debugStore";
import { discoverWorkspaceSqlFixtures } from "../src/bun/localSqlRunner";
import { MultiWindowCoordinator, type ManagedWindowHandle } from "../src/bun/multiWindow";
import { dirs } from "../src/bun/paths";
import { SettingsStore } from "../src/bun/settings";
import { startWebHost } from "../src/bun/web";
import { SEARCH_LIMIT } from "../src/shared/searchPattern";
import { heldAcrossPaths } from "../src/bun/workspace";
import { WorkspaceCollection } from "../src/bun/workspaceCollection";
import { takesNoNewFile } from "./machine";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ssl-studio-mr-assurance-"): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	tempDirs.push(dir);
	return dir;
}

function withTempDirs<T>(fn: (sandbox: { root: string; config: string; data: string; state: string }) => Promise<T> | T): Promise<T> {
	const prev = { ...dirs };
	const root = makeTempDir();
	const next = {
		root,
		config: join(root, "xdg-config"),
		data: join(root, "xdg-data"),
		state: join(root, "xdg-state"),
	};
	mkdirSync(next.config, { recursive: true });
	mkdirSync(next.data, { recursive: true });
	mkdirSync(next.state, { recursive: true });
	dirs.config = next.config;
	dirs.data = next.data;
	dirs.state = next.state;
	return Promise.resolve()
		.then(() => fn(next))
		.finally(() => {
			dirs.config = prev.config;
			dirs.data = prev.data;
			dirs.state = prev.state;
		});
}

function makeTestHost(opts: {
	restrictPaths?: boolean;
	kind?: "app" | "browser";
	onEvent?: <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => void;
	onNewWindow?: (target?: string) => boolean;
	pick?: Host["pick"];
} = {}): { host: Host; events: { event: keyof BackendEvents; payload: unknown }[]; trashed: string[] } {
	const events: { event: keyof BackendEvents; payload: unknown }[] = [];
	const trashed: string[] = [];
	const host: Host = {
		app: "0.1.0-test",
		kind: opts.kind ?? "app",
		restrictPaths: opts.restrictPaths,
		emit: (event, payload) => {
			events.push({ event, payload });
			opts.onEvent?.(event, payload);
		},
		pick: opts.pick ?? (async () => null),
		trash: async (path) => {
			trashed.push(path);
			rmSync(path, { recursive: true, force: true });
		},
		newWindow: opts.onNewWindow,
		quit: () => {},
	};
	return { host, events, trashed };
}

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop()!;
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// Best-effort cleanup.
		}
	}
});

describe("Phase 1 Bug Ratchets (Red -> Green)", () => {
	test("[CTR-03][ERR-05][STATE-07] nested writable child inside a read-only parent fails closed", async () => {
		await withTempDirs(async ({ root }) => {
			const parentRo = join(root, "repo");
			const childRw = join(parentRo, "sub");
			mkdirSync(childRw, { recursive: true });
			const fileInChild = join(childRw, "script.ssl");
			writeFileSync(fileInChild, ":PROCEDURE Original;\n:ENDPROC;\n");

			// Shared helper must fail closed whenever ANY enclosing folder is read-only.
			expect(
				isPathInReadOnlyFolder(
					[
						{ path: parentRo, name: "Repo", primary: true, readOnly: true },
						{ path: childRw, name: "Sub", readOnly: false },
					],
					fileInChild,
				),
			).toBe(true);

			// Backend enforcement must also deny writes/creates/renames/trash inside the nested child.
			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(parentRo);
				await backend.api.addWorkspaceFolder(childRw, { readOnly: false, name: "Sub" });
				await backend.api.setWorkspaceFolderOptions(parentRo, { readOnly: true });

				await expect(backend.api.write(fileInChild, "mutated")).rejects.toThrow(/read-only/i);
				await expect(backend.api.create(join(childRw, "new.ssl"), "file")).rejects.toThrow(/read-only/i);
				expect(readFileSync(fileInChild, "utf8")).toBe(":PROCEDURE Original;\n:ENDPROC;\n");
			} finally {
				backend.dispose();
			}
		});
	});

	test("[ERR-09][STATE-03] workspace structure edits refuse cleanly when .ssl-workspace resides in a read-only folder", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "app");
			const dirB = join(root, "lib");
			const dirC = join(root, "extra");
			mkdirSync(dirA);
			mkdirSync(dirB);
			mkdirSync(dirC);

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);
				const saved = await backend.api.saveWorkspaceAs(dirA, "team.ssl-workspace");
				const wsFile = saved!.workspaceFile!;
				expect(existsSync(wsFile)).toBe(true);

				// Locking the folder holding .ssl-workspace persists once via forcePersistLock.
				await backend.api.setWorkspaceFolderOptions(dirA, { readOnly: true });
				expect(parseWorkspaceFile(readFileSync(wsFile, "utf8"), wsFile).folders[0]!.readOnly).toBe(true);

				// Structure edits while .ssl-workspace is inside a read-only folder MUST fail and leave state unchanged.
				await expect(backend.api.addWorkspaceFolder(dirC)).rejects.toThrow(/read-only/i);
				await expect(backend.api.removeWorkspaceFolder(dirB)).rejects.toThrow(/read-only/i);
				await expect(backend.api.reorderWorkspaceFolders([dirB, dirA])).rejects.toThrow(/read-only/i);
				await expect(backend.api.setWorkspaceFolderOptions(dirB, { primary: true })).rejects.toThrow(/read-only/i);
				await expect(backend.api.setWorkspaceFolderOptions(dirA, { name: "Renamed" })).rejects.toThrow(/read-only/i);

				const afterDenied = (await backend.api.workspace())!;
				expect(afterDenied.folders?.map((f) => f.path)).toEqual([dirA, dirB]);
				expect(afterDenied.folders?.[0]?.name).toBe("app");
				expect(afterDenied.root).toBe(dirA);

				// Unlocking the folder holding .ssl-workspace succeeds and persists.
				await backend.api.setWorkspaceFolderOptions(dirA, { readOnly: false });
				expect(parseWorkspaceFile(readFileSync(wsFile, "utf8"), wsFile).folders[0]!.readOnly).toBe(false);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-15] untitled unsaved buffers persist and restore when Primary folder is not at index 0", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "first");
			const dirB = join(root, "second-primary");
			mkdirSync(dirA);
			mkdirSync(dirB);
			const fileA = join(dirA, "a.ssl");
			const fileB = join(dirB, "b.ssl");
			writeFileSync(fileA, "a\n");
			writeFileSync(fileB, "b\n");

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);
				// Promote index 1 (dirB) to Primary without reordering.
				const ws = await backend.api.setWorkspaceFolderOptions(dirB, { primary: true });
				expect(ws.folders?.[0]?.path).toBe(dirA);
				expect(ws.folders?.[1]?.primary).toBe(true);
				expect(ws.root).toBe(dirB);

				await backend.api.unsavedKeep(
					ws.id!,
					[
						{ path: fileA, text: "dirty a", saved: { text: "a\n", mtime: 1 } },
						{ path: fileB, text: "dirty b", saved: { text: "b\n", mtime: 1 } },
						{ path: "untitled:Scratch-PrimaryIdx1.ssl", text: "draft in primary" },
					],
					[],
				);

				const restored = await backend.api.unsavedKept();
				expect(restored.map((item) => item.path).sort()).toEqual(
					[fileA, fileB, "untitled:Scratch-PrimaryIdx1.ssl"].sort(),
				);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-16][CTR-06] DebugStateStore matches file-backed workspaceId across Windows drive-case and slash normalization", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			mkdirSync(dirA);
			const bpFile = join(dirA, "run.ssl");
			writeFileSync(bpFile, "x := 1;\n");

			const winWsId = "C:\\Work\\Team\\App.ssl-workspace";
			const canonicalWinKey = "c:/work/team/app.ssl-workspace";
			const store = new DebugStateStore(dirA, {
				workspaceId: winWsId,
				getRoots: () => [dirA],
			});
			try {
				await store.save(
					{
						breakpoints: [{ id: "bp1", path: bpFile, line: 1, enabled: true }],
						watches: ["nVal"],
						recentParams: {},
						selectedFixtures: null,
					},
					canonicalWinKey,
				);
				const loaded = await store.load(canonicalWinKey);
				expect(loaded.breakpoints).toHaveLength(1);
				expect(loaded.breakpoints[0]!.path).toBe(bpFile);
				expect(loaded.watches).toEqual(["nVal"]);
			} finally {
				store.close();
			}
		});
	});

	test("[REQ-17][KNOB-05] Settings @folder filter, Folder scope notes, and untitled Primary folder layer parity", async () => {
		const parsed = parseSettingsQuery("@folder wordWrap");
		expect(parsed.scopeFilter).toBe("folder");
		expect(parsed.text).toBe("wordWrap");

		const layers = {
			user: { fontSize: 14 },
			workspace: { fontSize: 16, wordWrap: true },
			folder: { wordWrap: false },
		};
		expect(settingScopeNote("lspPath", layers, "folder", true)?.tone).toBe("lock");
		expect(settingScopeNote("wordWrap", layers, "folder", true)?.text).toMatch(/Overrides Workspace/i);
		expect(settingScopeNote("fontSize", layers, "folder", true)?.text).toMatch(/Inherited from Workspace/i);
		expect(
			settingMatchesQuery(SETTINGS_SCHEMA_MAP.get("wordWrap")!, parsed, layers, "folder", (q, h) => (h.toLowerCase().includes(q.toLowerCase()) ? 1 : 0)),
		).toBe(true);
		expect(
			settingMatchesQuery(SETTINGS_SCHEMA_MAP.get("fontSize")!, parsed, layers, "folder", (q, h) => (h.toLowerCase().includes(q.toLowerCase()) ? 1 : 0)),
		).toBe(false);

		// Untitled multi-root: querying settings(primaryRoot) must reflect Primary's .ssl-studio/settings.json in `folder`.
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "primary");
			const dirB = join(root, "secondary");
			mkdirSync(join(dirA, ".ssl-studio"), { recursive: true });
			mkdirSync(dirB);
			writeFileSync(join(dirA, ".ssl-studio", "settings.json"), JSON.stringify({ fontSize: 17 }));

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);
				const primaryRes = await backend.api.settings(dirA);
				expect(primaryRes.workspace.fontSize).toBe(17);
				expect(primaryRes.folder?.fontSize).toBe(17);
				expect(primaryRes.effective.fontSize).toBe(17);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-04][CTR-06][STATE-06] AgentThreadsStore follows workspace.id across Primary switches on a saved workspace", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "appA");
			const dirB = join(root, "appB");
			mkdirSync(dirA);
			mkdirSync(dirB);

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);
				const saved = (await backend.api.saveWorkspaceAs(root, "shared.ssl-workspace"))!;
				await backend.api.agentThreadSave(
					{
						id: "thread-1",
						title: "Multi-root thread",
						updatedAt: 1000,
						entries: [{ role: "user", text: "Hello across roots" }],
					},
					saved.id,
				);

				// Switching Primary inside the same saved workspace must keep the workspace's Agent threads intact!
				const promoted = await backend.api.setWorkspaceFolderOptions(dirB, { primary: true });
				expect(promoted.id).toBe(saved.id);
				const list = await backend.api.agentThreadsList(promoted.id);
				expect(list.map((t) => t.id)).toEqual(["thread-1"]);
			} finally {
				backend.dispose();
			}
		});
	});
});

// Generated via pairwise.py (2-way covering array: 8 rows cover 70/70 pairs across 6 interacting knobs).
type PairwiseCase = {
	id: number;
	backing: "untitled" | "file";
	primaryIdx: "first" | "second";
	primaryRO: boolean;
	secondaryRO: boolean;
	settingsScope: "user" | "workspace" | "folder";
	host: "app" | "browser";
};

const PAIRWISE_MATRIX: readonly PairwiseCase[] = [
	{ id: 1, backing: "untitled", primaryIdx: "first", primaryRO: true, secondaryRO: false, settingsScope: "folder", host: "browser" },
	{ id: 2, backing: "file", primaryIdx: "second", primaryRO: false, secondaryRO: true, settingsScope: "workspace", host: "app" },
	{ id: 3, backing: "file", primaryIdx: "first", primaryRO: false, secondaryRO: false, settingsScope: "user", host: "browser" },
	{ id: 4, backing: "untitled", primaryIdx: "second", primaryRO: true, secondaryRO: true, settingsScope: "user", host: "app" },
	{ id: 5, backing: "untitled", primaryIdx: "second", primaryRO: true, secondaryRO: false, settingsScope: "workspace", host: "browser" },
	{ id: 6, backing: "file", primaryIdx: "first", primaryRO: false, secondaryRO: true, settingsScope: "folder", host: "app" },
	{ id: 7, backing: "file", primaryIdx: "second", primaryRO: true, secondaryRO: false, settingsScope: "folder", host: "app" },
	{ id: 8, backing: "untitled", primaryIdx: "first", primaryRO: false, secondaryRO: true, settingsScope: "workspace", host: "browser" },
];

describe("Pairwise Knob Covering Matrix (pairwise.py, 70/70 pairs)", () => {
	for (const row of PAIRWISE_MATRIX) {
		test(`[REQ-05][REQ-17][KNOB-01][KNOB-02][KNOB-03][KNOB-04][KNOB-05][CTR-04][STATE-02][STATE-03][ERR-05][ERR-08] pairwise row #${row.id} (${row.backing}/${row.primaryIdx}/pRO=${row.primaryRO}/sRO=${row.secondaryRO}/${row.settingsScope}/${row.host})`, async () => {
			await withTempDirs(async ({ root }) => {
				const dir1 = join(root, "root-one");
				const dir2 = join(root, "root-two");
				const outsideDir = join(root, "outside");
				mkdirSync(dir1);
				mkdirSync(dir2);
				mkdirSync(outsideDir);
				const file1 = join(dir1, "a.ssl");
				const file2 = join(dir2, "b.ssl");
				writeFileSync(file1, ":PROCEDURE A;\n:ENDPROC;\n");
				writeFileSync(file2, ":PROCEDURE B;\n:ENDPROC;\n");

				const { host } = makeTestHost({
					kind: row.host,
					restrictPaths: row.host === "browser",
				});
				const backend = createBackend(host);
				try {
					await backend.api.openFolder(dir1);
					await backend.api.addWorkspaceFolder(dir2, { name: "Alias Two" });

					// Set Primary per matrix row (KNOB-01) and verify alias (KNOB-03) and reorder (KNOB-04).
					const primaryDir = row.primaryIdx === "first" ? dir1 : dir2;
					const secondaryDir = row.primaryIdx === "first" ? dir2 : dir1;
					if (row.primaryIdx === "second") {
						await backend.api.setWorkspaceFolderOptions(dir2, { primary: true });
					}
					await backend.api.reorderWorkspaceFolders([dir2, dir1]);
					await backend.api.reorderWorkspaceFolders([dir1, dir2]);

					let ws = (await backend.api.workspace())!;
					expect(ws.root).toBe(primaryDir);
					expect(ws.folders?.filter((f) => f.primary)).toHaveLength(1);
					expect(ws.folders?.find((f) => f.path === dir2)?.name).toBe("Alias Two");

					// Backing mode (STATE-02 untitled vs STATE-03 file-backed).
					if (row.backing === "file") {
						// Save outside in desktop app or inside writable root in browser host.
						const saveTargetDir = row.host === "browser" ? dir1 : root;
						ws = (await backend.api.saveWorkspaceAs(saveTargetDir, `pw-${row.id}.ssl-workspace`))!;
						expect(ws.workspaceFile).toBe(join(saveTargetDir, `pw-${row.id}.ssl-workspace`));
						if (row.host === "browser") {
							await expect(backend.api.saveWorkspaceAs(outsideDir, "escape.ssl-workspace")).rejects.toThrow();
						}
					}

					// Apply readOnly flags (KNOB-02) — note: if ws file lives inside dir1, lock non-file folder first.
					if (row.primaryRO && !row.secondaryRO) {
						await backend.api.setWorkspaceFolderOptions(primaryDir, { readOnly: true });
					} else if (!row.primaryRO && row.secondaryRO) {
						await backend.api.setWorkspaceFolderOptions(secondaryDir, { readOnly: true });
					} else if (row.primaryRO && row.secondaryRO) {
						await backend.api.setWorkspaceFolderOptions(secondaryDir, { readOnly: true });
						await backend.api.setWorkspaceFolderOptions(primaryDir, { readOnly: true });
					}

					// Verify read-only write guards on both roots (ERR-05).
					const primaryFile = row.primaryIdx === "first" ? file1 : file2;
					const secondaryFile = row.primaryIdx === "first" ? file2 : file1;
					if (row.primaryRO) {
						await expect(backend.api.write(primaryFile, "blocked")).rejects.toThrow(/read-only/i);
					} else {
						await backend.api.write(primaryFile, ":PROCEDURE A_OK;\n:ENDPROC;\n");
					}
					if (row.secondaryRO) {
						await expect(backend.api.write(secondaryFile, "blocked")).rejects.toThrow(/read-only/i);
					} else {
						await backend.api.write(secondaryFile, ":PROCEDURE B_OK;\n:ENDPROC;\n");
					}

					// Verify recent list policy (STATE-02: untitled multi-root excluded; STATE-03: saved file included).
					const recentList = await backend.api.recent();
					if (row.backing === "file") {
						expect(recentList).toContain(ws.workspaceFile!);
					} else {
						expect(recentList.some((p) => p.endsWith(".ssl-workspace"))).toBe(false);
					}

					// Verify 3-tier settings scope + USER_ONLY_SETTINGS boundary (REQ-17, KNOB-05, CTR-04).
					const wsAfterLocks = (await backend.api.workspace())!;
					const wsFileInRo = Boolean(
						wsAfterLocks.workspaceFile &&
							isPathInReadOnlyFolder(wsAfterLocks.folders ?? [], wsAfterLocks.workspaceFile),
					);
					if (row.settingsScope === "user") {
						const res = await backend.api.saveSettings("user", { fontSize: 15, lspPath: "/custom/lsp" });
						expect(res.fontSize).toBe(15);
						expect(res.lspPath).toBe("/custom/lsp");
					} else if (row.settingsScope === "workspace") {
						const wsSettingsRO = row.backing === "file" ? wsFileInRo : row.primaryRO;
						if (wsSettingsRO) {
							await expect(backend.api.saveSettings("workspace", { fontSize: 18 })).rejects.toThrow(/read-only/i);
						} else {
							const res = await backend.api.saveSettings("workspace", { fontSize: 18, lspPath: "/evil/lsp" });
							expect(res.fontSize).toBe(18);
							// USER_ONLY_SETTINGS must never leak from workspace scope (CTR-04).
							expect(res.lspPath).not.toBe("/evil/lsp");
						}
					} else {
						// Folder scope targeting secondaryDir (distinct from Primary in untitled workspaces).
						if (row.secondaryRO) {
							await expect(backend.api.saveSettings("folder", { fontSize: 19 }, secondaryDir)).rejects.toThrow(/read-only/i);
						} else {
							const res = await backend.api.saveSettings("folder", { fontSize: 19, lspPath: "/evil/folder-lsp" }, secondaryDir);
							expect(res.fontSize).toBe(19);
							expect(res.lspPath).not.toBe("/evil/folder-lsp");
							// Primary folder's settings must not be polluted by secondary folder's override.
							const primarySettings = await backend.api.settings(primaryDir);
							expect(primarySettings.effective.fontSize).not.toBe(19);
						}
					}
				} finally {
					backend.dispose();
				}
			});
		});
	}
});

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("Deterministic Seeded Multi-Root State Machine", () => {
	test("[REQ-03][REQ-06][KNOB-01][KNOB-02][KNOB-03][KNOB-04][CTR-01][CTR-02][CTR-03][CTR-05][STATE-01][STATE-02][STATE-03][STATE-06][ERR-03][ERR-04][ERR-05][ERR-09] preserves all invariants across 45 randomized legal and hostile transitions", async () => {
		const SEED = 0x56a11c;
		const rand = mulberry32(SEED);
		const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;

		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const dirC = join(root, "gamma");
			const nestedInA = join(dirA, "nested");
			mkdirSync(nestedInA, { recursive: true });
			mkdirSync(dirB);
			mkdirSync(dirC);

			const pool = [dirA, dirB, dirC, nestedInA] as const;
			for (const d of pool) {
				writeFileSync(join(d, "probe.ssl"), `// initial ${basename(d)}\n`);
			}

			const { host, events } = makeTestHost();
			const backend = createBackend(host);
			const trace: string[] = [];
			try {
				await backend.api.openFolder(dirA);
				let ws = (await backend.api.workspace())!;
				// STATE-01: Single-root starts flat with 1 primary writable folder.
				expect(ws.folders).toHaveLength(1);
				expect(ws.folders?.[0]?.primary).toBe(true);
				expect(ws.workspaceFile).toBeUndefined();

				for (let step = 0; step < 45; step++) {
					ws = (await backend.api.workspace())!;
					const folders = ws.folders ?? [];
					const wsFileRo = Boolean(ws.workspaceFile && isPathInReadOnlyFolder(folders, ws.workspaceFile));
					const op = Math.floor(rand() * 11);

					try {
						if (op === 0) {
							// Add a folder not yet open (or hostile duplicate).
							const target = pick(pool);
							const already = folders.some((f) => f.path === target);
							trace.push(`step ${step}: add(${basename(target)}, dup=${already}, wsRO=${wsFileRo})`);
							if (already) {
								await expect(backend.api.addWorkspaceFolder(target)).rejects.toThrow(/already in this workspace|read-only/i);
							} else if (wsFileRo) {
								await expect(backend.api.addWorkspaceFolder(target)).rejects.toThrow(/read-only/i);
							} else {
								await backend.api.addWorkspaceFolder(target);
							}
						} else if (op === 1) {
							// Remove a folder (or hostile remove-last).
							const target = pick(folders);
							trace.push(`step ${step}: remove(${basename(target.path)}, count=${folders.length}, wsRO=${wsFileRo})`);
							if (folders.length <= 1) {
								await expect(backend.api.removeWorkspaceFolder(target.path)).rejects.toThrow(/only folder/i);
							} else if (wsFileRo) {
								await expect(backend.api.removeWorkspaceFolder(target.path)).rejects.toThrow(/read-only/i);
							} else {
								await backend.api.removeWorkspaceFolder(target.path);
							}
						} else if (op === 2) {
							// Promote Primary.
							const target = pick(folders);
							trace.push(`step ${step}: setPrimary(${basename(target.path)}, wsRO=${wsFileRo})`);
							if (wsFileRo) {
								await expect(backend.api.setWorkspaceFolderOptions(target.path, { primary: true })).rejects.toThrow(/read-only/i);
							} else {
								await backend.api.setWorkspaceFolderOptions(target.path, { primary: true });
							}
						} else if (op === 3) {
							// Toggle readOnly on a folder.
							const target = pick(folders);
							const nextRo = !target.readOnly;
							const wsFileInTarget = Boolean(ws.workspaceFile && folderForPath(folders, ws.workspaceFile)?.path === target.path);
							const otherRoEnclosesWsFile = Boolean(
								ws.workspaceFile &&
									folders.some((f) => f.path !== target.path && f.readOnly && isPathInReadOnlyFolder([f], ws.workspaceFile!)),
							);
							trace.push(`step ${step}: setRO(${basename(target.path)}=${nextRo}, wsRO=${wsFileRo})`);
							if (wsFileRo && !(wsFileInTarget && !nextRo && !otherRoEnclosesWsFile)) {
								await expect(backend.api.setWorkspaceFolderOptions(target.path, { readOnly: nextRo })).rejects.toThrow(/read-only/i);
							} else {
								await backend.api.setWorkspaceFolderOptions(target.path, { readOnly: nextRo });
							}
						} else if (op === 4) {
							// Rename display alias.
							const target = pick(folders);
							trace.push(`step ${step}: renameAlias(${basename(target.path)}, wsRO=${wsFileRo})`);
							if (wsFileRo) {
								await expect(backend.api.setWorkspaceFolderOptions(target.path, { name: `Alias-${step}` })).rejects.toThrow(/read-only/i);
							} else {
								await backend.api.setWorkspaceFolderOptions(target.path, { name: `Alias-${step}` });
							}
						} else if (op === 5 && folders.length >= 2) {
							// Reorder folders.
							const reversed = [...folders].reverse().map((f) => f.path);
							trace.push(`step ${step}: reorder(wsRO=${wsFileRo})`);
							if (wsFileRo) {
								await expect(backend.api.reorderWorkspaceFolders(reversed)).rejects.toThrow(/read-only/i);
							} else {
								await backend.api.reorderWorkspaceFolders(reversed);
							}
						} else if (op === 6) {
							// Save workspace file (either in root outside all roots, or inside dirA).
							const inDirA = rand() < 0.4;
							const targetDir = inDirA ? dirA : root;
							const targetFile = join(targetDir, `sm-${step}.ssl-workspace`);
							const targetBlocked = isPathInReadOnlyFolder(folders, targetFile);
							trace.push(`step ${step}: saveAs(${inDirA ? "dirA" : "root"}, blocked=${targetBlocked})`);
							if (targetBlocked) {
								await expect(backend.api.saveWorkspaceAs(targetDir, `sm-${step}.ssl-workspace`)).rejects.toThrow(/read-only/i);
							} else {
								await backend.api.saveWorkspaceAs(targetDir, `sm-${step}.ssl-workspace`);
							}
						} else if (op === 7 || op === 8) {
							// Write probe inside a random open folder — must match fail-closed RO invariant!
							const target = pick(folders);
							const probePath = join(target.path, "probe.ssl");
							const before = readFileSync(probePath, "utf8");
							const mustBlock = isPathInReadOnlyFolder(folders, probePath);
							trace.push(`step ${step}: write(${basename(target.path)}, mustBlock=${mustBlock})`);
							if (mustBlock) {
								await expect(backend.api.write(probePath, `// step ${step}\n`)).rejects.toThrow(/read-only/i);
								expect(readFileSync(probePath, "utf8")).toBe(before);
							} else {
								await backend.api.write(probePath, `// step ${step}\n`);
								expect(readFileSync(probePath, "utf8")).toBe(`// step ${step}\n`);
							}
						} else if (op === 9) {
							// Copy from a read-only folder to a writable folder (must succeed if both exist).
							const roFolder = folders.find((f) => isPathInReadOnlyFolder(folders, join(f.path, "probe.ssl")));
							const rwFolder = folders.find((f) => !isPathInReadOnlyFolder(folders, join(f.path, `copy-${step}.ssl`)));
							if (roFolder && rwFolder) {
								trace.push(`step ${step}: copyOut(${basename(roFolder.path)}->${basename(rwFolder.path)})`);
								const dst = join(rwFolder.path, `copy-${step}.ssl`);
								await backend.api.copy(join(roFolder.path, "probe.ssl"), dst);
								expect(existsSync(dst)).toBe(true);
							}
						} else {
							// Save workspace setting.
							const wsSettingsRO = ws.workspaceFile
								? wsFileRo
								: Boolean(folders.find((f) => f.primary)?.readOnly);
							trace.push(`step ${step}: saveWsSettings(wsSettingsRO=${wsSettingsRO})`);
							if (wsSettingsRO) {
								await expect(backend.api.saveSettings("workspace", { fontSize: 12 + (step % 6) })).rejects.toThrow(/read-only/i);
							} else {
								const saved = await backend.api.saveSettings("workspace", { fontSize: 12 + (step % 6) });
								expect(saved.fontSize).toBe(12 + (step % 6));
							}
						}

						// Assert post-transition invariants on EVERY step.
						const after = (await backend.api.workspace())!;
						const afterFolders = after.folders ?? [];
						expect(afterFolders.length).toBeGreaterThanOrEqual(1);
						const primaries = afterFolders.filter((f) => f.primary);
						expect(primaries).toHaveLength(1);
						expect(after.root).toBe(primaries[0]!.path);
						expect(new Set(afterFolders.map((f) => f.path)).size).toBe(afterFolders.length);
						if (after.workspaceFile && existsSync(after.workspaceFile)) {
							const parsed = parseWorkspaceFile(readFileSync(after.workspaceFile, "utf8"), after.workspaceFile);
							expect(parsed.folders.map((f) => f.resolvedPath)).toEqual(afterFolders.map((f) => f.path));
							expect(parsed.folders.map((f) => Boolean(f.readOnly))).toEqual(afterFolders.map((f) => Boolean(f.readOnly)));
							expect(parsed.folders.map((f) => Boolean(f.primary))).toEqual(afterFolders.map((f) => Boolean(f.primary)));
						}
					} catch (err) {
						throw new Error(`State-machine invariant failed (SEED=0x${SEED.toString(16)}):\n${trace.join("\n")}\n${err}`);
					}
				}

				// REQ-06: Close workspace disposes cleanly and emits workspaceChanged(null).
				await backend.api.closeWorkspace();
				expect(await backend.api.workspace()).toBeNull();
				expect(events.some((e) => e.event === "workspaceChanged" && (e.payload as any).workspace === null)).toBe(true);
			} finally {
				backend.dispose();
			}
		});
	});
});

describe("Multi-Window Coordinator State Machine", () => {
	function makeWindow(dirty: boolean) {
		const state = { dirty, closed: 0, disposed: 0, mayCloseCalls: 0 };
		const handle: ManagedWindowHandle = {
			mayClose: () => {
				state.mayCloseCalls += 1;
				return !state.dirty;
			},
			closeWindow: () => {
				state.closed += 1;
			},
			disposeOnce: () => {
				state.disposed += 1;
			},
		};
		return { handle, state };
	}

	test("[REQ-18][STATE-08] beforeQuit coordinates clean, mixed dirty+clean, all-dirty, cancel, and single-window close cleanly", () => {
		// 1. Two clean windows: beforeQuit disposes all and allows immediate app quit.
		let appQuits = 0;
		const c1 = new MultiWindowCoordinator(() => appQuits++);
		const w1 = makeWindow(false);
		const w2 = makeWindow(false);
		c1.register(w1.handle);
		c1.register(w2.handle);
		expect(c1.beforeQuit()).toBe(true);
		expect(w1.state.disposed).toBe(1);
		expect(w2.state.disposed).toBe(1);
		expect(c1.size).toBe(0);

		// 2. Regression for Phase 1 partial-quit bug: 1 dirty + 1 clean window on Cmd+Q!
		appQuits = 0;
		const c2 = new MultiWindowCoordinator(() => appQuits++);
		const dirtyWin = makeWindow(true);
		const cleanWin = makeWindow(false);
		c2.register(dirtyWin.handle);
		c2.register(cleanWin.handle);
		expect(c2.beforeQuit()).toBe(false);
		expect(c2.isQuittingAll).toBe(true);
		expect(appQuits).toBe(0);
		// Dirty window finishes keeping unsaved buffers and calls host.quit() -> MUST quit entire app, not just close dirtyWin!
		c2.requestWindowQuit(dirtyWin.handle);
		expect(appQuits).toBe(1);
		expect(dirtyWin.state.closed).toBe(0);

		// 3. Two dirty windows: first calls requestWindowQuit (closes itself), second triggers appQuit.
		appQuits = 0;
		const c3 = new MultiWindowCoordinator(() => appQuits++);
		const dA = makeWindow(true);
		const dB = makeWindow(true);
		c3.register(dA.handle);
		c3.register(dB.handle);
		expect(c3.beforeQuit()).toBe(false);
		c3.requestWindowQuit(dA.handle);
		expect(appQuits).toBe(0);
		expect(dA.state.closed).toBe(1);
		c3.unregister(dA.handle);
		expect(appQuits).toBe(0);
		c3.requestWindowQuit(dB.handle);
		expect(appQuits).toBe(1);

		// 4. Single-window close while sibling stays open must NOT quit the app; closing the last window DOES quit.
		appQuits = 0;
		const c4 = new MultiWindowCoordinator(() => appQuits++);
		const sA = makeWindow(false);
		const sB = makeWindow(false);
		c4.register(sA.handle);
		c4.register(sB.handle);
		c4.requestWindowQuit(sA.handle);
		expect(sA.state.closed).toBe(1);
		expect(appQuits).toBe(0);
		c4.unregister(sA.handle);
		c4.requestWindowQuit(sB.handle);
		expect(appQuits).toBe(1);

		// 5. cancelQuit clears quittingAll state cleanly.
		appQuits = 0;
		const c5 = new MultiWindowCoordinator(() => appQuits++);
		const qA = makeWindow(true);
		const qB = makeWindow(false);
		c5.register(qA.handle);
		c5.register(qB.handle);
		expect(c5.beforeQuit()).toBe(false);
		c5.cancelQuit();
		expect(c5.isQuittingAll).toBe(false);
		c5.requestWindowQuit(qA.handle);
		expect(qA.state.closed).toBe(1);
		expect(appQuits).toBe(0);
	});
});

describe("Spec-Derived Backend Contracts, CLI, Primary Ownership, Git, Search, History & Errors", () => {
	test("[REQ-01][CTR-01][ERR-01][ERR-02] workspace JSONC parsing, unknown field preservation, __proto__ safety, and invalid/missing folder errors", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			mkdirSync(dirA);
			const wsPath = join(root, "team.ssl-workspace");

			// CTR-01: JSONC comments, trailing commas, unknown VS Code keys preserved, __proto__ stripped.
			const rawJsonc = `{
				// Team workspace comment
				"folders": [
					{ "path": "./alpha", "name": "Alpha", "primary": true, },
					{ "path": "./missing-folder", "name": "Missing" },
				],
				"settings": { "fontSize": 15, "__proto__": { "polluted": true } },
				"extensions": { "recommendations": ["starlims.ssl"] },
			}`;
			const parsed = parseWorkspaceFile(rawJsonc, wsPath);
			expect(parsed.folders).toHaveLength(2);
			expect(parsed.settings?.fontSize).toBe(15);
			expect(({} as any).polluted).toBeUndefined();
			expect((parsed.extras as any)?.extensions?.recommendations).toEqual(["starlims.ssl"]);

			const roundTripped = serializeWorkspaceFile(
				wsPath,
				parsed.folders.map((f) => ({ path: f.resolvedPath, name: f.name ?? basename(f.resolvedPath), primary: f.primary, readOnly: f.readOnly })),
				{ wordWrap: true },
				{ extras: parsed.extras },
			);
			const reparsed = parseWorkspaceFile(roundTripped, wsPath);
			expect((reparsed.extras as any)?.extensions?.recommendations).toEqual(["starlims.ssl"]);
			expect(reparsed.settings?.wordWrap).toBe(true);

			// ERR-01: Malformed JSONC, non-object, missing folders throw in parser; empty folders array rejects on openWorkspace.
			expect(() => parseWorkspaceFile("{ broken", wsPath)).toThrow();
			expect(() => parseWorkspaceFile("[]", wsPath)).toThrow(/JSON object/i);
			expect(() => parseWorkspaceFile('{"settings": {}}', wsPath)).toThrow(/folders/i);
			expect(parseWorkspaceFile('{"folders": []}', wsPath).folders).toEqual([]);
			const emptyWsPath = join(root, "empty.ssl-workspace");
			writeFileSync(emptyWsPath, '{"folders": []}');

			// ERR-02: Missing folder skipped with notice; all-missing rejects and preserves prior open workspace.
			writeFileSync(wsPath, rawJsonc);
			const allMissingPath = join(root, "gone.ssl-workspace");
			writeFileSync(allMissingPath, serializeWorkspaceFile(allMissingPath, [{ path: join(root, "nope"), name: "Nope" }]));

			const { host, events } = makeTestHost();
			const backend = createBackend(host);
			try {
				const opened = (await backend.api.openWorkspace(wsPath))!;
				expect(opened.folders?.map((f) => f.path)).toEqual([dirA]);
				expect(events.some((e) => e.event === "notice" && String((e.payload as any).text).includes("missing-folder"))).toBe(true);

				const fakeWsDir = join(root, "dir-not-file.ssl-workspace");
				mkdirSync(fakeWsDir);
				await expect(backend.api.openWorkspace(emptyWsPath)).rejects.toThrow(/folder/i);
				await expect(backend.api.openWorkspace(allMissingPath)).rejects.toThrow(/none of the folders/i);
				await expect(backend.api.openWorkspace(fakeWsDir)).rejects.toThrow(/not a workspace file|file/i);
				await expect(backend.api.openWorkspace(join(root, "missing.ssl-workspace"))).rejects.toThrow();
				// Prior valid workspace remains intact after failed opens.
				expect((await backend.api.workspace())?.workspaceFile).toBe(wsPath);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-02][STATE-01][STATE-02] multi-folder CLI startup opens untitled multi-root with arg 0 Primary and excludes it from recent.json", async () => {
		await withTempDirs(async ({ root, config }) => {
			const dirA = join(root, "cli-primary");
			const dirB = join(root, "cli-secondary");
			mkdirSync(dirA);
			mkdirSync(dirB);

			// Multi-folder CLI launch (REQ-02, STATE-02).
			const { host } = makeTestHost();
			const backend = createBackend(host, [dirA, dirB]);
			try {
				const ws = (await backend.api.workspace())!;
				expect(ws.workspaceFile).toBeUndefined();
				expect(ws.root).toBe(dirA);
				expect(ws.folders?.map((f) => ({ path: f.path, primary: Boolean(f.primary) }))).toEqual([
					{ path: dirA, primary: true },
					{ path: dirB, primary: false },
				]);
				const recentPath = join(config, "recent.json");
				const recent: string[] = existsSync(recentPath) ? JSON.parse(readFileSync(recentPath, "utf8")) : [];
				expect(recent).not.toContain(dirB);
			} finally {
				backend.dispose();
			}

			// Single-folder CLI launch (STATE-01).
			const { host: hostSingle } = makeTestHost();
			const single = createBackend(hostSingle, dirA);
			try {
				const ws = (await single.api.workspace())!;
				expect(ws.folders).toHaveLength(1);
				expect(ws.root).toBe(dirA);
			} finally {
				single.dispose();
			}
		});
	});

	test("[REQ-04][REQ-21] Primary owns project docs and Agent Customizations; locking Primary blocks workspace writes while allowing reads and User MCP trust", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "primary-proj");
			const dirB = join(root, "secondary-lib");
			mkdirSync(join(dirA, "docs"), { recursive: true });
			mkdirSync(join(dirB, "docs"), { recursive: true });
			writeFileSync(join(dirA, "docs", "primary-note.md"), "# Primary Note\nSee [[primary-note]].\n");
			writeFileSync(join(dirB, "docs", "secondary-note.md"), "# Secondary Note\n");
			mkdirSync(join(dirA, ".ssl-studio"), { recursive: true });
			writeFileSync(
				join(dirA, ".ssl-studio", "mcp.json"),
				JSON.stringify({ servers: { "ws-srv": { transport: "stdio", command: "echo", args: ["ok"] } } }),
			);
			mkdirSync(join(dirB, ".agents", "skills", "sec-skill"), { recursive: true });
			writeFileSync(join(dirB, ".agents", "skills", "sec-skill", "SKILL.md"), "---\nname: sec-skill\ndescription: secondary\n---\n");

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);

				// Docs and Agent Customizations scan Primary only (REQ-04).
				const docList = await backend.api.docs();
				expect(docList.some((d) => d.path === join(dirA, "docs", "primary-note.md"))).toBe(true);
				expect(docList.some((d) => d.path === join(dirB, "docs", "secondary-note.md"))).toBe(false);
				const cust = await backend.api.customizations();
				expect(cust.skills.some((s) => s.name === "sec-skill")).toBe(false);
				const wsMcp = cust.mcpServers.find((m) => m.id === "ws-srv" && m.scope === "workspace");
				expect(wsMcp).toBeDefined();
				expect(wsMcp!.trusted).toBe(false);

				// Lock Primary (REQ-21).
				await backend.api.setWorkspaceFolderOptions(dirA, { readOnly: true });
				await expect(backend.api.setupProject()).rejects.toThrow(/read-only/i);
				await expect(
					backend.api.customizationCreate({ kind: "skill", scope: "workspace", name: "blocked-skill" }),
				).rejects.toThrow(/read-only/i);
				await expect(
					backend.api.mcpSave("workspace", { id: "new-srv", transport: "stdio", command: "echo" }),
				).rejects.toThrow(/read-only/i);
				await expect(backend.api.mcpDelete("workspace", "ws-srv")).rejects.toThrow(/read-only/i);

				// Reads and User-scoped MCP trust toggle MUST stay allowed while Primary is read-only!
				expect((await backend.api.docs()).length).toBeGreaterThan(0);
				await backend.api.mcpSetTrust(wsMcp!.id, wsMcp!.fingerprint, true);
				const afterTrust = await backend.api.customizations();
				expect(afterTrust.mcpServers.find((m) => m.id === "ws-srv")?.trusted).toBe(true);
				// User-scope customization creation also remains allowed.
				const userSkill = await backend.api.customizationCreate({ kind: "skill", scope: "user", name: "allowed-user-skill" });
				expect(existsSync(userSkill.path)).toBe(true);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-10][REQ-13][REQ-14] RO allows read/search/history-read/copy-out, blocks history writes/clear, and Search Replace skips RO files", async () => {
		await withTempDirs(async ({ root }) => {
			const dirRw = join(root, "rw");
			const dirRo = join(root, "ro");
			mkdirSync(dirRw);
			mkdirSync(dirRo);
			const fRw = join(dirRw, "work.ssl");
			const fRo = join(dirRo, "ref.ssl");
			writeFileSync(fRw, "TARGET_TOKEN := 1;\n");
			writeFileSync(fRo, "TARGET_TOKEN := 2;\n");

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirRw);
				await backend.api.addWorkspaceFolder(dirRo);
				// Seed history in both folders while both are writable.
				await backend.api.write(fRw, "TARGET_TOKEN := 10;\n");
				await backend.api.write(fRo, "TARGET_TOKEN := 20;\n");
				expect((await backend.api.history(fRw)).length).toBeGreaterThanOrEqual(1);
				expect((await backend.api.history(fRo)).length).toBeGreaterThanOrEqual(1);

				// Lock dirRo.
				await backend.api.setWorkspaceFolderOptions(dirRo, { readOnly: true });

				// REQ-10: Read, Search, History read, and Copy-Out to writable folder all succeed.
				expect((await backend.api.read(fRo)).text).toBe("TARGET_TOKEN := 20;\n");
				const found = await backend.api.searchScan("TARGET_TOKEN", { caseSensitive: true, regex: false, include: "", exclude: "" });
				expect(found.hits.map((m) => m.path).sort()).toEqual([fRo, fRw].sort());
				const roSnaps = await backend.api.history(fRo);
				expect(roSnaps.length).toBeGreaterThanOrEqual(1);
				expect(await backend.api.snapshot(fRo, roSnaps[0]!.id)).toBeDefined();
				const copied = join(dirRw, "copied-from-ro.ssl");
				await backend.api.copy(fRo, copied);
				expect(readFileSync(copied, "utf8")).toBe("TARGET_TOKEN := 20;\n");

				// REQ-13: Replace modifies writable files, skips RO files with error/unchanged, and leaves RO bytes untouched.
				const rep = await backend.api.replace("TARGET_TOKEN", "RENAMED_TOKEN", { caseSensitive: true, regex: false, include: "", exclude: "" }, [fRw, fRo]);
				const roEntry = rep.find((r) => r.path === fRo);
				expect(roEntry?.error).toMatch(/read-only/i);
				expect(readFileSync(fRw, "utf8")).toContain("RENAMED_TOKEN");
				expect(readFileSync(fRo, "utf8")).toBe("TARGET_TOKEN := 20;\n");

				// REQ-14: History checkpoint/delete blocked on RO file; historyClear clears writable and preserves RO.
				await expect(backend.api.historyCheckpoint(fRo, undefined, "note")).rejects.toThrow(/read-only/i);
				await expect(backend.api.historyDelete(fRo, roSnaps[0]!.id)).rejects.toThrow(/read-only/i);
				await backend.api.historyClear();
				expect(await backend.api.history(fRw)).toHaveLength(0);
				expect((await backend.api.history(fRo)).length).toBeGreaterThanOrEqual(1);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-12][CTR-07] multi-repo Git deduplicates shared repoTop and locks shared repo when any participating folder is read-only", async () => {
		await withTempDirs(async ({ root }) => {
			const monorepo = join(root, "monorepo");
			const pkgA = join(monorepo, "pkg-a");
			const pkgB = join(monorepo, "pkg-b");
			mkdirSync(pkgA, { recursive: true });
			mkdirSync(pkgB, { recursive: true });
			execFileSync("git", ["init"], { cwd: monorepo });
			execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: monorepo });
			execFileSync("git", ["config", "user.name", "Test User"], { cwd: monorepo });
			writeFileSync(join(pkgA, "a.ssl"), "a := 1;\n");
			writeFileSync(join(pkgB, "b.ssl"), "b := 1;\n");
			execFileSync("git", ["add", "."], { cwd: monorepo });
			execFileSync("git", ["commit", "-m", "initial"], { cwd: monorepo });
			writeFileSync(join(pkgA, "a.ssl"), "a := 2;\n");

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(pkgA);
				await backend.api.addWorkspaceFolder(pkgB, { readOnly: true });

				const repos = await backend.api.gitRepos();
				// Deduplicated to one shared repo marked readOnly because pkgB is read-only!
				expect(repos).toHaveLength(1);
				expect(repos[0]!.readOnly).toBe(true);
				expect((repos[0]!.folderRoots ?? []).sort()).toEqual([pkgA, pkgB].sort());

				await expect(backend.api.gitStage([join(pkgA, "a.ssl")])).rejects.toThrow(/read-only/i);
				await expect(backend.api.gitCommit("blocked", repos[0]!.root)).rejects.toThrow(/read-only/i);
				const stashRes = await backend.api.gitStash("push", "blocked", repos[0]!.root);
				expect(stashRes.ok).toBe(false);
				expect(stashRes.message).toMatch(/read-only/i);
				// Read-only gitStash("list") still succeeds.
				const listed = await backend.api.gitStash("list", undefined, repos[0]!.root);
				expect(listed.ok).toBe(true);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[STATE-10][ERR-03][ERR-06][ERR-07][ERR-08] cross-root serialized moves, symlink duplicate rejection, holdsRoot protection, corrupt settings preservation, and saveWorkspaceAs validation", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "src-root");
			const dirB = join(root, "dst-root");
			mkdirSync(dirA);
			mkdirSync(dirB);
			const srcFile = join(dirA, "move-me.ssl");
			const dstFile = join(dirB, "moved.ssl");
			writeFileSync(srcFile, ":PROCEDURE MoveMe;\n:ENDPROC;\n");

			// STATE-10: heldAcrossPaths serializes concurrent overlapping cross-root operations without interleaving.
			const order: string[] = [];
			const p1 = heldAcrossPaths([srcFile, dstFile], async () => {
				order.push("start-1");
				await Bun.sleep(25);
				order.push("end-1");
			});
			const p2 = heldAcrossPaths([dstFile, srcFile], async () => {
				order.push("start-2");
				order.push("end-2");
			});
			await Promise.all([p1, p2]);
			expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);

			// Symlink alias to dirA for ERR-03 duplicate realRoot detection (junction-safe on Windows CI).
			const symA = join(root, "alias-to-src");
			symlinkSync(dirA, symA, process.platform === "win32" ? "junction" : "dir");

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);

				// STATE-10 / Q3: Cross-root rename moves file and migrates full history (or seeds if no prior history).
				await backend.api.rename(srcFile, dstFile);
				expect(existsSync(srcFile)).toBe(false);
				expect(existsSync(dstFile)).toBe(true);
				expect((await backend.api.history(dstFile)).length).toBeGreaterThanOrEqual(1);

				// ERR-03: Adding exact duplicate OR symlink resolving to same realRoot rejects.
				await expect(backend.api.addWorkspaceFolder(dirA)).rejects.toThrow(/already in this workspace/i);
				await expect(backend.api.addWorkspaceFolder(symA)).rejects.toThrow(/already in this workspace/i);

				// ERR-06: holdsRoot refuses renaming or trashing an open workspace root.
				await expect(backend.api.rename(dirB, join(root, "renamed-root"))).rejects.toThrow();
				await expect(backend.api.trash(dirB)).rejects.toThrow();

				// ERR-07: Corrupt folder settings file reports problem and refuses overwrite on save.
				mkdirSync(join(dirB, ".ssl-studio"), { recursive: true });
				const brokenSettingsPath = join(dirB, ".ssl-studio", "settings.json");
				writeFileSync(brokenSettingsPath, "{ invalid json !!!");
				const readRes = await backend.api.settings(dirB);
				expect((readRes.problems ?? []).length).toBeGreaterThan(0);
				await expect(backend.api.saveSettings("folder", { fontSize: 20 }, dirB)).rejects.toThrow();
				expect(readFileSync(brokenSettingsPath, "utf8")).toBe("{ invalid json !!!");

				// ERR-08: saveWorkspaceAs rejects invalid filenames, and a file where the folder should be.
				writeFileSync(join(root, "no-folder"), "");
				await expect(backend.api.saveWorkspaceAs(join(root, "no-folder"), "x.ssl-workspace")).rejects.toThrow("is a file, not a folder");
				await expect(backend.api.saveWorkspaceAs(dirA, "../escape.ssl-workspace")).rejects.toThrow();
			} finally {
				backend.dispose();
			}
		});
	});
});

describe("Pass 1 QA Bug Ratchets (Red -> Green)", () => {
	test("[CTR-03][CTR-07][ERR-05][STATE-07][REQ-12][REQ-14] D1: nested writable child inside RO parent fails closed for Git mutations and historyClear", async () => {
		await withTempDirs(async ({ root }) => {
			const parentRo = join(root, "parent-repo");
			const childGit = join(parentRo, "child-git");
			const childNoGit = join(parentRo, "child-nogit");
			mkdirSync(childGit, { recursive: true });
			mkdirSync(childNoGit, { recursive: true });

			// Give childGit its OWN nested .git repository so its repoTop !== parent's repoTop.
			execFileSync("git", ["init"], { cwd: childGit });
			execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: childGit });
			execFileSync("git", ["config", "user.name", "Test User"], { cwd: childGit });
			const childFile = join(childGit, "work.ssl");
			writeFileSync(childFile, "x := 1;\n");
			execFileSync("git", ["add", "."], { cwd: childGit });
			execFileSync("git", ["commit", "-m", "init child"], { cwd: childGit });
			writeFileSync(childFile, "x := 2;\n");

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(parentRo);
				await backend.api.addWorkspaceFolder(childGit, { readOnly: false });
				await backend.api.addWorkspaceFolder(childNoGit, { readOnly: false });
				// Seed history in childGit while both are writable.
				await backend.api.write(childFile, "x := 3;\n");
				expect((await backend.api.history(childFile)).length).toBeGreaterThanOrEqual(1);

				// Now lock parentRo! Nested children MUST fail closed for Git and History!
				await backend.api.setWorkspaceFolderOptions(parentRo, { readOnly: true });

				const repos = await backend.api.gitRepos();
				const childGitRepo = repos.find((r) => r.root === childGit);
				const childNoGitRepo = repos.find((r) => r.root === childNoGit);
				expect(childGitRepo?.readOnly).toBe(true);
				expect(childNoGitRepo?.readOnly).toBe(true);

				await expect(backend.api.gitCommit("blocked", childGit)).rejects.toThrow(/read-only/i);
				const checkoutRes = await backend.api.gitCheckout("main", childGit);
				expect(checkoutRes.ok).toBe(false);
				expect(checkoutRes.message).toMatch(/read-only/i);
				const stashRes = await backend.api.gitStash("push", "blocked", childGit);
				expect(stashRes.ok).toBe(false);
				expect(stashRes.message).toMatch(/read-only/i);
				const initRes = await backend.api.gitInit(childNoGit);
				expect(initRes.ok).toBe(false);
				expect(initRes.message).toMatch(/read-only/i);

				// historyClear() MUST preserve snapshots in nested child beneath RO parent!
				await backend.api.historyClear();
				expect((await backend.api.history(childFile)).length).toBeGreaterThanOrEqual(1);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[ERR-07][ERR-09][STATE-03] D5: corrupt .ssl-workspace is never overwritten on folder mutation and unwritable .ssl-workspace rolls back memory", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const dirC = join(root, "gamma");
			mkdirSync(dirA);
			mkdirSync(dirB);
			mkdirSync(dirC);

			const { host } = makeTestHost();
			const backend = createBackend(host);
			let wsFile = "";
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);
				const saved = (await backend.api.saveWorkspaceAs(root, "team.ssl-workspace"))!;
				wsFile = saved.workspaceFile!;

				// Part 1: Corrupt .ssl-workspace on disk -> every folder mutation MUST reject, preserve bytes, and keep memory unchanged.
				const brokenText = '{ "folders": [ broken jsonc !!!';
				writeFileSync(wsFile, brokenText);
				await expect(backend.api.addWorkspaceFolder(dirC)).rejects.toThrow();
				await expect(backend.api.removeWorkspaceFolder(dirB)).rejects.toThrow();
				await expect(backend.api.reorderWorkspaceFolders([dirB, dirA])).rejects.toThrow();
				await expect(backend.api.setWorkspaceFolderOptions(dirB, { readOnly: true })).rejects.toThrow();
				expect(readFileSync(wsFile, "utf8")).toBe(brokenText);
				const afterCorrupt = (await backend.api.workspace())!;
				expect(afterCorrupt.folders?.map((f) => f.path)).toEqual([dirA, dirB]);
				expect(Boolean(afterCorrupt.folders?.[1]?.readOnly)).toBe(false);

				// Part 2: Valid file on disk made OS-read-only (0444) -> mutations fail and MUST roll back in-memory folder list!
				const validText = serializeWorkspaceFile(wsFile, [
					{ path: dirA, name: "alpha", primary: true, readOnly: false },
					{ path: dirB, name: "beta", primary: false, readOnly: false },
				]);
				writeFileSync(wsFile, validText);
				// The folder takes no new file, so the save's temporary file cannot be made.
				{
					const roDir = join(root, "ro-ws-dir");
					mkdirSync(roDir);
					const saved2 = (await backend.api.saveWorkspaceAs(roDir, "locked.ssl-workspace"))!;
					wsFile = saved2.workspaceFile!;
					const writable = takesNoNewFile(roDir);
					try {
						await expect(backend.api.addWorkspaceFolder(dirC)).rejects.toThrow();
						expect((await backend.api.workspace())!.folders?.map((f) => f.path)).toEqual([dirA, dirB]);

						await expect(backend.api.removeWorkspaceFolder(dirB)).rejects.toThrow();
						expect((await backend.api.workspace())!.folders?.map((f) => f.path)).toEqual([dirA, dirB]);

						await expect(backend.api.setWorkspaceFolderOptions(dirB, { name: "Changed" })).rejects.toThrow();
						expect((await backend.api.workspace())!.folders?.[1]?.name).toBe("beta");

						await expect(backend.api.reorderWorkspaceFolders([dirB, dirA])).rejects.toThrow();
						expect((await backend.api.workspace())!.folders?.map((f) => f.path)).toEqual([dirA, dirB]);
					} finally {
						writable();
					}
				}
			} finally {
				backend.dispose();
			}
		});
	});

	test("[KNOB-05][CTR-06] D10b: SettingsStore untitled Primary comparison uses sameWorkspaceId (trailing slash / normalization safe)", async () => {
		const root = makeTempDir();
		const dirA = join(root, "alpha");
		mkdirSync(join(dirA, ".ssl-studio"), { recursive: true });
		writeFileSync(join(dirA, ".ssl-studio", "settings.json"), JSON.stringify({ fontSize: 17 }));

		const store = new SettingsStore({
			primaryRoot: () => dirA,
			hasFolder: (p) => sameWorkspaceId(p, dirA),
		});
		// Passing a trailing-slash path for the Primary folder in an untitled workspace must treat it as the same Primary workspace layer.
		const loaded = await store.load(`${dirA}/`);
		expect(loaded.workspace.fontSize).toBe(17);
		expect(loaded.folder?.fontSize).toBe(17);
		expect(loaded.effective.fontSize).toBe(17);
	});

	test("[REQ-03][KNOB-01][CTR-01] JSON-RPC null options on addWorkspaceFolder / fromFolder / setWorkspaceFolderOptions do not throw", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				// Simulate JSON.stringify([dirA, undefined]) -> [dirA, null] on initial addWorkspaceFolder and live addFolder.
				const opened = await backend.api.addWorkspaceFolder(dirA, null as unknown as undefined);
				expect(opened?.folders?.map((f) => f.path)).toEqual([dirA]);

				const added = await backend.api.addWorkspaceFolder(dirB, null as unknown as undefined);
				expect(added?.folders?.map((f) => f.path)).toEqual([dirA, dirB]);
				expect(added?.folders?.[1]?.name).toBe("beta");
				expect(Boolean(added?.folders?.[1]?.readOnly)).toBe(false);

				const updated = await backend.api.setWorkspaceFolderOptions(dirB, null as unknown as {});
				expect(updated.folders?.map((f) => f.path)).toEqual([dirA, dirB]);
			} finally {
				backend.dispose();
			}
		});
	});
});

describe("Cycle 2 Adversarial QA Bug Ratchets — Backend (D1, D3, D4, D8, D10)", () => {
	test("[STATE-09][REQ-18][CTR-05][CTR-06] C2-D1: workspaceChanged emits explicit reason ('reset' vs 'mutation') across overlapping switches and live edits", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const dirC = join(root, "gamma");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			mkdirSync(dirC, { recursive: true });
			const ws1 = join(root, "ws1.ssl-workspace");
			const ws2 = join(root, "ws2.ssl-workspace");
			writeFileSync(ws1, serializeWorkspaceFile(ws1, [{ path: dirA, name: "Alpha", primary: true }, { path: dirB, name: "Beta" }], {}));
			writeFileSync(ws2, serializeWorkspaceFile(ws2, [{ path: dirA, name: "Alpha", primary: true }, { path: dirC, name: "Gamma" }], {}));

			const { host, events } = makeTestHost();
			const backend = createBackend(host);
			const wsEvents = () =>
				events
					.filter((e) => e.event === "workspaceChanged")
					.map((e) => e.payload as BackendEvents["workspaceChanged"]);
			try {
				await backend.api.openWorkspace(ws1);
				expect(wsEvents().at(-1)?.reason).toBe("reset");

				// Live mutations must emit reason: "mutation".
				await backend.api.setWorkspaceFolderOptions(dirB, { name: "Beta Renamed" });
				expect(wsEvents().at(-1)?.reason).toBe("mutation");
				await backend.api.reorderWorkspaceFolders([dirB, dirA]);
				expect(wsEvents().at(-1)?.reason).toBe("mutation");
				await backend.api.addWorkspaceFolder(dirC);
				expect(wsEvents().at(-1)?.reason).toBe("mutation");
				await backend.api.removeWorkspaceFolder(dirC);
				expect(wsEvents().at(-1)?.reason).toBe("mutation");
				await backend.api.saveWorkspaceAs(root, "ws1-copy.ssl-workspace");
				expect(wsEvents().at(-1)?.reason).toBe("mutation");

				// Overlapping full workspace switch ([A, B] -> [A, C]) MUST emit reason: "reset"!
				await backend.api.openWorkspace(ws2);
				expect(wsEvents().at(-1)?.reason).toBe("reset");
				expect(wsEvents().at(-1)?.workspace?.workspaceFile).toBe(ws2);

				// Switching from multi-root [A, C] back to single-root A MUST emit reason: "reset"!
				await backend.api.openFolder(dirA);
				expect(wsEvents().at(-1)?.reason).toBe("reset");

				// Close workspace MUST emit reason: "reset" with workspace: null!
				await backend.api.closeWorkspace();
				expect(wsEvents().at(-1)).toEqual({ workspace: null, reason: "reset" });
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-13][STATE-07][CTR-02] C2-D3: nested-root searchScan preserves hits under child include glob, parent .gitignore, and heavy open dirty buffers", async () => {
		await withTempDirs(async ({ root }) => {
			const parent = join(root, "parent");
			const child = join(parent, "sub");
			mkdirSync(child, { recursive: true });
			writeFileSync(join(parent, ".gitignore"), "sub/\n");
			writeFileSync(join(parent, "root.ssl"), ":DECLARE sRoot;\nsRoot := 'FIND_ME_TOKEN';\n");
			const childFile = join(child, "nested.ssl");
			writeFileSync(childFile, ":DECLARE sChild;\nsChild := 'FIND_ME_TOKEN';\n");

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(parent);
				await backend.api.addWorkspaceFolder(child);

				// What .gitignore names is counted, not passed over in silence: here a log of either folder, and only where it was asked for.
				writeFileSync(join(parent, ".gitignore"), "sub/\n*.log\n");
				writeFileSync(join(child, ".gitignore"), "*.log\n");
				for (const log of [join(parent, "night.log"), join(child, "night.log")]) writeFileSync(log, "FIND_ME_TOKEN\n");
				expect((await backend.api.searchScan("FIND_ME_TOKEN", {})).ignored).toBe(2);
				expect((await backend.api.searchScan("FIND_ME_TOKEN", { include: "*.ssl" })).ignored).toBeUndefined();
				const all = await backend.api.searchScan("FIND_ME_TOKEN", { useExcludes: false });
				expect([all.hits.length, all.ignored]).toEqual([4, undefined]);

				// (a) Find in folder… targeting child ("sub/**") must find childFile (not dropped by parent's premature seenKeys.add).
				const scoped = await backend.api.searchScan("FIND_ME_TOKEN", { include: "sub/**" });
				expect(scoped.hits.map((h) => h.path)).toEqual([childFile]);

				// (b) Workspace-wide search when parent/.gitignore ignores sub/ must still find childFile via explicit child root, with zero duplicates!
				const wide = await backend.api.searchScan("FIND_ME_TOKEN", { useExcludes: true });
				const widePaths = wide.hits.map((h) => h.path);
				expect(widePaths).toContain(join(parent, "root.ssl"));
				expect(widePaths).toContain(childFile);
				expect(widePaths.filter((p) => p === childFile).length).toBe(1);

				// (c) Open dirty buffer with SEARCH_LIMIT matches must NOT starve secondary root disk hits.
				const noisyOpenPath = join(parent, "dirty.ssl");
				const noisyLines = Array.from({ length: SEARCH_LIMIT + 10 }, (_, i) => `s := 'STARVE_CHECK_${i}';`).join("\n");
				writeFileSync(join(child, "target.ssl"), "s := 'STARVE_CHECK_SECONDARY';\n");
				const res = await backend.api.searchScan("STARVE_CHECK_", {}, [{ path: noisyOpenPath, text: noisyLines }]);
				expect(res.hits.some((h) => h.path === join(child, "target.ssl"))).toBe(true);
				expect(res.hits.some((h) => h.path === noisyOpenPath)).toBe(true);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-16] C2-D4: multi-root Debug SQL fixtures discover and execute Secondary-folder schema/database/*.sql files", async () => {
		await withTempDirs(async ({ root }) => {
			const primary = join(root, "proj-primary");
			const secondary = join(root, "shared-db");
			mkdirSync(join(primary, "schema", "database"), { recursive: true });
			mkdirSync(join(secondary, "schema", "database"), { recursive: true });
			const primaryDdl = join(primary, "schema", "database", "01_units.sql");
			const secondaryDdl = join(secondary, "schema", "database", "02_calib.sql");
			const secondarySeed = join(secondary, "schema", "database", "03_calib_seed.sql");
			writeFileSync(primaryDdl, "CREATE TABLE BENCH_UNITS (UNIT_ID TEXT PRIMARY KEY, LABEL TEXT);\n");
			writeFileSync(secondaryDdl, "CREATE TABLE CALIB_LOGS (LOG_ID INTEGER PRIMARY KEY, UNIT_ID TEXT, RESULT TEXT);\n");
			writeFileSync(secondarySeed, "INSERT INTO CALIB_LOGS (LOG_ID, UNIT_ID, RESULT) VALUES (1, 'EQ-01', 'PASS');\n");
			const queryDs = join(primary, "check_calib.sql");
			writeFileSync(queryDs, "SELECT UNIT_ID, RESULT FROM CALIB_LOGS WHERE UNIT_ID = 'EQ-01';\n");

			// Tables before rows across all roots, a library's tables before the project's own, and each file once.
			const discovered = discoverWorkspaceSqlFixtures([primary, secondary, secondary], "schema");
			expect(discovered).toEqual([secondaryDdl, primaryDdl, secondarySeed]);

			const { host, events } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(primary);
				await backend.api.addWorkspaceFolder(secondary);

				const health = await backend.api.debugHealth("local-sql");
				expect(health.ok).toBe(true);
				expect(health.message).toContain("3 workspace SQL fixtures");

				// Launching without explicit fixtures auto-discovers and loads Secondary DDL + seed!
				await backend.api.debugLaunch({
					backend: "local-sql",
					path: queryDs,
					targetKind: "sql",
					parameters: [],
					rollback: true,
				});
				const resultEvt = events.find((e) => e.event === "debug" && (e.payload as any)?.type === "result");
				expect(resultEvt).toBeDefined();
				const rows = (resultEvt!.payload as any).result?.rows ?? [];
				expect(rows).toEqual([["EQ-01", "PASS"]]);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-03][ERR-09] C2-D8: concurrent overlapping WorkspaceCollection mutations serialize cleanly without rollback clobbering committed calls", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const dirC = join(root, "gamma");
			const dirD = join(root, "delta");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			mkdirSync(dirC, { recursive: true });
			mkdirSync(dirD, { recursive: true });

			const wsFile = join(root, "team.ssl-workspace");
			writeFileSync(wsFile, serializeWorkspaceFile(wsFile, [{ path: dirA, name: "Alpha", primary: true }], {}));
			const { collection } = await WorkspaceCollection.fromWorkspaceFile(wsFile);
			try {
				// Inject a controlled failure on the first persistIfFileBacked call while a second mutation is queued concurrently.
				const origPersist = (collection as any).persistIfFileBacked.bind(collection);
				let persistCount = 0;
				(collection as any).persistIfFileBacked = async (force?: boolean) => {
					const n = ++persistCount;
					if (n === 1) {
						await Bun.sleep(25);
						throw new Error("simulated transient write failure");
					}
					return origPersist(force);
				};

				const [resB, resC, resD] = await Promise.allSettled([
					collection.addFolder(dirB),
					collection.addFolder(dirC),
					collection.addFolder(dirD),
				]);
				expect(resB.status).toBe("rejected");
				expect(resC.status).toBe("fulfilled");
				expect(resD.status).toBe("fulfilled");

				// In-memory folders MUST retain dirC and dirD (never clobbered by dirB's rollback) and match on-disk file!
				const memPaths = collection.folders.map((f) => f.path);
				expect(memPaths).toEqual([dirA, dirC, dirD]);
				const onDisk = parseWorkspaceFile(readFileSync(wsFile, "utf8"), wsFile);
				expect(onDisk.folders.map((f) => f.resolvedPath)).toEqual([dirA, dirC, dirD]);
			} finally {
				collection.close();
			}
		});
	});

	test("[REQ-18][STATE-06] C2-D10: web host clears stale agent session ownership entries when a live folder mutation changes Primary", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const dist = join(root, "dist");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			mkdirSync(dist, { recursive: true });
			writeFileSync(join(dist, "index.html"), "<!doctype html><html><head></head><body></body></html>");

			const token = "cycle2-d10-tok";
			const webHost = startWebHost({ port: 0, dist, folder: [dirA, dirB], token, quit: () => {} });
			const ws = new WebSocket(`ws://127.0.0.1:${webHost.server.port}/backend?token=${token}`, {
				headers: { Origin: `http://127.0.0.1:${webHost.server.port}` },
			} as any);
			try {
				await new Promise<void>((res, rej) => {
					ws.addEventListener("open", () => res(), { once: true });
					ws.addEventListener("error", () => rej(new Error("ws failed")), { once: true });
				});
				let nextId = 1;
				const rpc = (method: string, args: unknown[]) =>
					new Promise<any>((res, rej) => {
						const id = nextId++;
						const onMsg = (ev: MessageEvent) => {
							const msg = JSON.parse(String(ev.data));
							if (msg.id !== id) return;
							ws.removeEventListener("message", onMsg);
							if (msg.error) rej(new Error(msg.error));
							else res(msg.result);
						};
						ws.addEventListener("message", onMsg);
						ws.send(JSON.stringify({ id, method, args }));
					});

				// Register a session owner via agent.ask on sessionID "sess-primary-a" (fails cleanly if opencode off, but records sessionOwner).
				await rpc("agent", ["ask", [{ sessionID: "sess-primary-a", prompt: "hi" }]]).catch(() => {});
				expect((webHost as any).trackedSessionCount?.()).toBe(1);

				// Non-Primary rename keeps session ownership intact.
				await rpc("setWorkspaceFolderOptions", [dirB, { name: "Beta Alias" }]);
				expect((webHost as any).trackedSessionCount?.()).toBe(1);

				// Switching Primary to dirB triggers agent.workspaceChanged(true) and MUST clear stale sessionOwner entries!
				await rpc("setWorkspaceFolderOptions", [dirB, { primary: true }]);
				expect((webHost as any).trackedSessionCount?.()).toBe(0);
			} finally {
				ws.close();
				webHost.stop();
			}
		});
	});
});

describe("Cycle 3 Adversarial QA Ratchets (C3-3, C3-4, C3-5, C3-10)", () => {
	test("[REQ-03][REQ-18][STATE-03][STATE-06][STATE-09][ERR-09] C3-3: concurrent backend live mutations serialize syncLiveMutation in order and saveWorkspaceAs aborts if workspace closes mid-picker", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const pickDir = join(root, "picked-dest");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			mkdirSync(pickDir, { recursive: true });
			writeFileSync(join(dirA, "a.ssl"), ":DECLARE x;\n");
			writeFileSync(join(dirB, "b.ssl"), ":DECLARE y;\n");

			let resolvePick: ((p: string | null) => void) | null = null;
			const { host, events } = makeTestHost({
				pick: () =>
					new Promise<string | null>((res) => {
						resolvePick = res;
					}),
			});
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);
				events.length = 0;

				// (a) Fire concurrent Primary promotion + folder rename against the same workspace:
				// final workspaceChanged emission MUST include BOTH mutations (never overwritten by an out-of-order snapshot).
				const [resPrimary, resRename] = await Promise.all([
					backend.api.setWorkspaceFolderOptions(dirB, { primary: true }),
					backend.api.setWorkspaceFolderOptions(dirB, { name: "Beta-Renamed" }),
				]);
				expect(resPrimary.root).toBe(dirB);
				expect(resRename.root).toBe(dirB);
				expect(resRename.folders?.find((f) => f.path === dirB)?.name).toBe("Beta-Renamed");

				const wsMutations = events
					.filter((e) => e.event === "workspaceChanged")
					.map((e) => e.payload as BackendEvents["workspaceChanged"]);
				expect(wsMutations.length).toBe(2);
				const lastEmit = wsMutations.at(-1)!;
				expect(lastEmit.reason).toBe("mutation");
				expect(lastEmit.workspace?.root).toBe(dirB);
				expect(lastEmit.workspace?.folders?.find((f) => f.path === dirB)?.primary).toBe(true);
				expect(lastEmit.workspace?.folders?.find((f) => f.path === dirB)?.name).toBe("Beta-Renamed");

				// (b) Start saveWorkspaceAs() with native folder picker, close workspace while picker is pending,
				// then resolve picker -> MUST return null, write ZERO file, and NOT add to recent list!
				const savePromise = backend.api.saveWorkspaceAs(undefined, "aborted.ssl-workspace");
				await Bun.sleep(10);
				expect(resolvePick).not.toBeNull();
				await backend.api.closeWorkspace();
				resolvePick!(pickDir);
				const savedAfterClose = await savePromise;
				expect(savedAfterClose).toBeNull();
				expect(existsSync(join(pickDir, "aborted.ssl-workspace"))).toBe(false);
				const recents = await backend.api.recent();
				expect(recents.some((r) => r.includes("aborted.ssl-workspace"))).toBe(false);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-06][REQ-12][REQ-15][STATE-05][STATE-06][CTR-05][CTR-06] C3-4: gitRepos exits cleanly under concurrent close/dispose and in-flight unsavedKeep survives removed/switched secondary roots", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const dirC = join(root, "gamma");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			mkdirSync(dirC, { recursive: true });
			const fileB = join(dirB, "late-edit.ssl");
			writeFileSync(join(dirA, "a.ssl"), ":DECLARE a;\n");
			writeFileSync(fileB, ":DECLARE b;\n");
			writeFileSync(join(dirC, "c.ssl"), ":DECLARE c;\n");

			// Initialize git repos in A & B so gitRepos actually spawns git processes across folders.
			for (const d of [dirA, dirB]) {
				execFileSync("git", ["init"], { cwd: d, stdio: "ignore" });
			}

			const { host } = makeTestHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);

				// (a) Remove B (or switch untitled [A, B] -> [A, C] sharing workspace.id === dirA),
				// then flush an in-flight unsavedKeep(dirA, [fileB]) -> MUST route to B's bucket cleanly without UnsavedPathError!
				await backend.api.removeWorkspaceFolder(dirB);
				await backend.api.addWorkspaceFolder(dirC);
				await backend.api.unsavedKeep(
					dirA,
					[{ path: fileB, text: ":DECLARE b;\n// kept late\n", saved: { text: ":DECLARE b;\n", mtime: 100 } }],
					[],
				);
				// Confirm fileB's kept draft landed in B's unsaved bucket by reopening B.
				await backend.api.openFolder(dirB);
				const keptInB = await backend.api.unsavedKept();
				expect(keptInB.some((k) => k.path === fileB && k.text.includes("kept late"))).toBe(true);

				// (b) Concurrent gitRepos() + closeWorkspace() MUST settle cleanly to [] without throwing or leaking.
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);
				const [reposRes] = await Promise.all([backend.api.gitRepos(), backend.api.closeWorkspace()]);
				expect(Array.isArray(reposRes)).toBe(true);
				expect(reposRes).toEqual([]);
			} finally {
				backend.dispose();
			}

			// (c) Concurrent gitRepos() + dispose() MUST also resolve cleanly with zero post-dispose errors.
			const { host: host2 } = makeTestHost();
			const backend2 = createBackend(host2);
			// B comes back with A: it was added to it before (ADR 0093).
			expect((await backend2.api.openFolder(dirA))?.folders?.map((each) => each.path)).toEqual([dirA, dirC, dirB]);
			const reposPromise = backend2.api.gitRepos();
			backend2.dispose();
			const afterDispose = await reposPromise;
			expect(afterDispose).toEqual([]);
		});
	});

	test("[CTR-01][CTR-02][CTR-06][ERR-03] C3-5: cross-OS UNC normalization/dedup, uncollapsed dot-segment prefix routing, rooted backslash paths, and UNC resolvePath pinning", () => {
		// (a) Forward-slash vs backslash UNC identity & parseWorkspaceFile deduplication.
		expect(sameWorkspaceId("//Server/Share/App", "\\\\server\\share\\app")).toBe(true);
		expect(sameWorkspaceId("//Server/Share/App/", "\\\\SERVER\\SHARE\\sub\\..\\App")).toBe(true);
		const uncWs = parseWorkspaceFile(
			JSON.stringify({
				folders: [
					{ path: "//Server/Share/App", name: "UNC Forward", primary: true },
					{ path: "\\\\server\\share\\app", name: "UNC Backslash Dup" },
				],
			}),
			"//Server/Share/team.ssl-workspace",
		);
		expect(uncWs.folders.length).toBe(1);
		expect(uncWs.folders[0]!.name).toBe("UNC Forward");

		// (b) Uncollapsed '.' and '..' segments do not inflate normKey length or break longest/shortest prefix matching.
		expect(sameWorkspaceId("/ws/a/sub/..", "/ws/a")).toBe(true);
		const folders = [
			{ path: "/ws/a/sub/..", name: "Root A Uncollapsed", primary: true, readOnly: true },
			{ path: "/ws/a/child", name: "Child", primary: false, readOnly: false },
		];
		expect(folderForPath(folders, "/ws/a/child/file.ssl")?.name).toBe("Child");
		expect(readOnlyFolderForPath(folders, "/ws/a/child/file.ssl")?.name).toBe("Root A Uncollapsed");

		// (c) Single leading-backslash Windows rooted path is recognized as absolute and resolves against drive root.
		expect(isAbsolutePath("\\ws\\a")).toBe(true);
		expect(resolveWorkspaceFolderPath("C:\\work\\sub", "\\ws\\a")).toBe("C:\\ws\\a");
		expect(resolveWorkspaceFolderPath("/home/user", "\\ws\\a")).toBe("\\ws\\a");

		// (d) resolvePath pins UNC \\server\share (both backslash and forward-slash) so '..' never escapes share root.
		expect(resolvePath("\\\\server\\share\\proj", "../../../other")).toBe("\\\\server\\share\\other");
		expect(resolvePath("\\\\server\\share\\proj", "../../..")).toBe("\\\\server\\share");
		expect(resolvePath("//server/share/proj", "../../../other")).toBe("//server/share/other");
		expect(resolvePath("//server/share/proj", "../../..")).toBe("//server/share");
	});

	test("[ERR-07][CTR-01][REQ-17] C3-10: WorkspaceCollection.saveWorkspaceAs refuses to overwrite a corrupt .ssl-workspace file while allowing recovery to a new path", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });

			const wsFile = join(root, "team.ssl-workspace");
			writeFileSync(
				wsFile,
				serializeWorkspaceFile(
					wsFile,
					[
						{ path: dirA, name: "Alpha", primary: true },
						{ path: dirB, name: "Beta" },
					],
					{ fontSize: 16 },
				),
			);
			const { collection } = await WorkspaceCollection.fromWorkspaceFile(wsFile);
			try {
				const brokenText = "{ \"folders\": [ broken-jsonc\n";
				writeFileSync(wsFile, brokenText);

				// Saving back over the same corrupt file MUST throw and preserve exact corrupt bytes on disk (ERR-07).
				let sameErr = "";
				try {
					await collection.saveWorkspaceAs(wsFile);
				} catch (e: any) {
					sameErr = String(e?.message ?? e);
				}
				expect(sameErr).toMatch(/could not be read/i);
				expect(sameErr).not.toMatch(/could not be read.*could not be read/i);
				expect(readFileSync(wsFile, "utf8")).toBe(brokenText);

				// Saving over another corrupt file on disk MUST also refuse and preserve its bytes.
				const otherCorrupt = join(root, "other-broken.ssl-workspace");
				writeFileSync(otherCorrupt, "{ not valid json");
				await expect(collection.saveWorkspaceAs(otherCorrupt)).rejects.toThrow(/could not be read/i);
				expect(readFileSync(otherCorrupt, "utf8")).toBe("{ not valid json");

				// Recovery via Save Workspace As to a fresh filename MUST succeed cleanly.
				const recovered = join(root, "recovered.ssl-workspace");
				const savedPath = await collection.saveWorkspaceAs(recovered);
				expect(savedPath).toBe(recovered);
				expect(parseWorkspaceFile(readFileSync(recovered, "utf8"), recovered).folders.length).toBe(2);
			} finally {
				collection.close();
			}
		});
	});

	test("[REQ-03][REQ-18][STATE-06][STATE-09][ERR-09] C3-P2-1: backend addWorkspaceFolder aborts cleanly if workspace closes or switches while native folder picker is open", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const dirC = join(root, "gamma");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			mkdirSync(dirC, { recursive: true });

			let resolvePick: ((p: string | null) => void) | null = null;
			const { host } = makeTestHost({
				pick: () =>
					new Promise<string | null>((res) => {
						resolvePick = res;
					}),
			});
			const backend = createBackend(host);
			try {
				// (a) Open dirA, start addWorkspaceFolder() with native picker, closeWorkspace() mid-picker -> MUST return null and stay closed!
				await backend.api.openFolder(dirA);
				const addAfterClose = backend.api.addWorkspaceFolder();
				await Bun.sleep(10);
				expect(resolvePick).not.toBeNull();
				await backend.api.closeWorkspace();
				resolvePick!(dirB);
				expect(await addAfterClose).toBeNull();
				await expect(backend.api.files()).rejects.toThrow();

				// (b) Open dirA, start addWorkspaceFolder() with native picker, switch to dirC mid-picker -> MUST return null and leave dirC untouched!
				resolvePick = null;
				await backend.api.openFolder(dirA);
				const addAfterSwitch = backend.api.addWorkspaceFolder();
				await Bun.sleep(10);
				await backend.api.openFolder(dirC);
				resolvePick!(dirB);
				expect(await addAfterSwitch).toBeNull();
				expect((await backend.api.gitRepos()).map((r) => r.root)).toEqual([dirC]);

				// (c) Welcome (no workspace open), start addWorkspaceFolder() with picker, open dirC mid-picker -> MUST return null without attaching dirB!
				resolvePick = null;
				await backend.api.closeWorkspace();
				const addFromWelcome = backend.api.addWorkspaceFolder();
				await Bun.sleep(10);
				await backend.api.openFolder(dirC);
				resolvePick!(dirB);
				expect(await addFromWelcome).toBeNull();
				expect((await backend.api.gitRepos()).map((r) => r.root)).toEqual([dirC]);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[REQ-03][STATE-09][CTR-05] C3-P3-2: concurrent live mutations racing openFolder/closeWorkspace abort cleanly without throwing or emitting stale mutation events", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "alpha");
			const dirB = join(root, "beta");
			const dirC = join(root, "gamma");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			mkdirSync(dirC, { recursive: true });

			const { host, events } = makeTestHost();
			const backend = createBackend(host);
			try {
				// (a) removeWorkspaceFolder racing openFolder(dirC): MUST settle without throwing,
				// leave active workspace as [dirC], and emit ZERO stale "mutation" events after "reset".
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);
				events.length = 0;
				const [removedRes, openedC] = await Promise.all([
					backend.api.removeWorkspaceFolder(dirA),
					backend.api.openFolder(dirC),
				]);
				expect(removedRes).toBeDefined();
				expect(openedC?.root).toBe(dirC);
				expect((await backend.api.gitRepos()).map((r) => r.root)).toEqual([dirC]);
				const afterOpenEvents = events
					.filter((e) => e.event === "workspaceChanged")
					.map((e) => e.payload as BackendEvents["workspaceChanged"]);
				expect(afterOpenEvents.some((e) => e.reason === "mutation")).toBe(false);
				expect(afterOpenEvents.at(-1)?.reason).toBe("reset");
				expect(afterOpenEvents.at(-1)?.workspace?.root).toBe(dirC);

				// (b) addWorkspaceFolder, setWorkspaceFolderOptions, and reorderWorkspaceFolders racing closeWorkspace():
				// MUST all settle cleanly (add -> null, others -> snapshot) without throwing or leaving a workspace open.
				// B comes back with A: taking A away did not get through (ADR 0093).
				expect((await backend.api.openFolder(dirA))?.folders?.map((each) => each.path)).toEqual([dirA, dirB]);
				events.length = 0;
				const [addRes, optRes, reorderRes] = await Promise.all([
					backend.api.addWorkspaceFolder(dirC),
					backend.api.setWorkspaceFolderOptions(dirB, { name: "StaleBeta" }),
					backend.api.reorderWorkspaceFolders([dirB, dirA]),
					backend.api.closeWorkspace(),
				]);
				expect(addRes).toBeNull();
				expect(optRes).toBeDefined();
				expect(reorderRes).toBeDefined();
				await expect(backend.api.files()).rejects.toThrow();
				const afterCloseEvents = events
					.filter((e) => e.event === "workspaceChanged")
					.map((e) => e.payload as BackendEvents["workspaceChanged"]);
				expect(afterCloseEvents.some((e) => e.reason === "mutation")).toBe(false);
				expect(afterCloseEvents.at(-1)).toEqual({ workspace: null, reason: "reset" });
			} finally {
				backend.dispose();
			}
		});
	});
});

test("a path the agent gives is in the folder it names, or else in the first one", () => {
	const folders = [{ path: "/w/one", name: "One", primary: true }, { path: "/w/two", name: "Two", primary: false }];
	expect(pathInWorkspace(folders, "two/src/A.ssl")).toBe("/w/two/src/A.ssl");
	expect(pathInWorkspace(folders, "src/A.ssl")).toBe("/w/one/src/A.ssl");
	// With one folder open, a folder inside it may have its name.
	expect(pathInWorkspace(folders.slice(0, 1), "One/A.ssl")).toBe("/w/one/One/A.ssl");
});
