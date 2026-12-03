import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { contrast, TEXT } from "../src/shared/contrast";
import { flattenBarEntries, formatRecentFolderItem, isBarSubmenu, MENU_BAR } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import type { Workspace } from "../src/shared/protocol";
import {
	folderForPath,
	holdsAnyWorkspaceRoot,
	isInsideAnyRoot,
	isPathInReadOnlyFolder,
	isWorkspaceFilePath,
	parseWorkspaceFile,
	primaryFolderOf,
	relativeInWorkspace,
	serializeWorkspaceFile,
	workspaceDisplayName,
	workspaceFoldersOf,
	workspaceKeyOf,
} from "../src/shared/workspaceFile";
import { tabLabels } from "../src/view/editor/tabs";
import {
	ADD_FOLDER_TO_WORKSPACE,
	COPY,
	CUT,
	FIND_IN_FOLDER,
	menuEntriesFor,
	NEW_FILE,
	NEW_FOLDER,
	OPEN,
	PASTE,
	REMOVE_FOLDER_FROM_WORKSPACE,
	RENAME,
	RENAME_FOLDER_LABEL,
	SET_PRIMARY_FOLDER,
	TOGGLE_FOLDER_READONLY,
	TRASH,
} from "../src/view/panels/explorerMenu";
import { copyProblem, moveProblem } from "../src/view/panels/explorerMoves";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

const repoRead = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

function parseHex(h: string): [number, number, number] {
	return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
function toHex(r: number, g: number, b: number): string {
	const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
	return `#${c(r)}${c(g)}${c(b)}`;
}
function mixSrgb(fg: string, pct: number, bg: string): string {
	const [r1, g1, b1] = parseHex(fg);
	const [r2, g2, b2] = parseHex(bg);
	const a = pct / 100;
	return toHex(r1 * a + r2 * (1 - a), g1 * a + g2 * (1 - a), b1 * a + b2 * (1 - a));
}

function menuValues(entries: ReturnType<typeof menuEntriesFor>): string[] {
	const out: string[] = [];
	for (const e of entries) {
		if (e === "separator" || typeof e === "string") continue;
		if ("value" in e && e.value) out.push(e.value);
		if ("children" in e && e.children) {
			for (const c of e.children) {
				if (typeof c === "object" && c && "value" in c && c.value) out.push(c.value);
			}
		}
	}
	return out;
}

describe("Multi-root workspaces — shared helpers, tabs, Explorer menus, File menu, and 27-theme contrast (ADR 0056)", () => {
	const ws: Workspace = {
		root: "/work/app",
		name: "LIMS Workspace",
		id: "/work/lims.ssl-workspace",
		workspaceFile: "/work/lims.ssl-workspace",
		folders: [
			{ path: "/work/app", name: "App", primary: true, readOnly: false },
			{ path: "/work/ref-lib", name: "Reference Lib", primary: false, readOnly: true },
		],
	};

	test("workspaceFile helpers route paths, detect read-only ownership, and round-trip JSONC with unknown VS Code fields", () => {
		const folders = workspaceFoldersOf(ws);
		expect(primaryFolderOf(ws)?.name).toBe("App");
		expect(workspaceKeyOf(ws)).toBe("/work/lims.ssl-workspace");
		expect(isInsideAnyRoot(folders, "/work/ref-lib/src/Util.ssl")).toBe(true);
		expect(isInsideAnyRoot(folders, "/etc/passwd")).toBe(false);
		expect(folderForPath(folders, "/work/ref-lib/src/Util.ssl")?.name).toBe("Reference Lib");
		expect(isPathInReadOnlyFolder(folders, "/work/ref-lib/src/Util.ssl")).toBe(true);
		expect(isPathInReadOnlyFolder(folders, "/work/app/src/Util.ssl")).toBe(false);
		expect(holdsAnyWorkspaceRoot(folders, "/work")).toBe(true);
		expect(holdsAnyWorkspaceRoot(folders, "/work/app")).toBe(true);
		expect(holdsAnyWorkspaceRoot(folders, "/work/app/src")).toBe(false);
		expect(relativeInWorkspace(folders, "/work/ref-lib/src/Util.ssl")).toBe("Reference Lib/src/Util.ssl");
		expect(workspaceDisplayName(folders, "/work/lims.ssl-workspace")).toBe("lims");
		expect(workspaceDisplayName(folders)).toBe("App (Workspace)");
		expect(isWorkspaceFilePath("/work/lims.ssl-workspace")).toBe(true);
		expect(isWorkspaceFilePath("/work/lims.code-workspace")).toBe(true);
		expect(isWorkspaceFilePath("/work/app")).toBe(false);

		const raw = `{
			// VS Code workspace comments & trailing commas
			"folders": [
				{ "path": "./app", "name": "App", "primary": true },
				{ "path": "./ref-lib", "name": "Reference Lib", "readOnly": true },
			],
			"settings": { "fontSize": 15, "lspPath": "/evil/lsp" },
			"extensions": { "recommendations": ["example.ext"] },
		}`;
		const parsed = parseWorkspaceFile(raw, "/work/lims.ssl-workspace");
		expect(parsed.folders.length).toBe(2);
		expect(parsed.folders[0]?.primary).toBe(true);
		expect(parsed.folders[1]?.readOnly).toBe(true);
		expect(parsed.extras.extensions).toEqual({ recommendations: ["example.ext"] });

		const serialized = serializeWorkspaceFile(
			"/work/lims.ssl-workspace",
			parsed.folders.map((f) => ({
				path: f.resolvedPath,
				name: f.name ?? "",
				primary: f.primary,
				readOnly: f.readOnly,
			})),
			{ fontSize: 16 },
			{ extras: parsed.extras },
		);
		const reparsed = parseWorkspaceFile(serialized, "/work/lims.ssl-workspace");
		expect(reparsed.folders[1]?.readOnly).toBe(true);
		expect(reparsed.extras.extensions).toEqual({ recommendations: ["example.ext"] });
		expect(reparsed.settings.fontSize).toBe(16);
	});

	test("tabLabels disambiguates duplicate basenames across multi-root folders while keeping unique basenames clean", () => {
		const labels = tabLabels(
			["/work/app/Util.ssl", "/work/ref-lib/Util.ssl", "/work/app/Unique.ssl"],
			ws,
		);
		expect(labels.get("/work/app/Util.ssl")).toBe("Util.ssl · App");
		expect(labels.get("/work/ref-lib/Util.ssl")).toBe("Util.ssl · Reference Lib");
		expect(labels.get("/work/app/Unique.ssl")).toBe("Unique.ssl");
	});

	test("explorerMenu restricts read-only files/dirs to read/copy actions and shows multi-root workspace folder management items", () => {
		const roots = ["/work/app", "/work/ref-lib"];

		// Read-only file inside Reference Lib: Open, Copy, Copy path allowed; Cut, Paste, Rename, Trash excluded.
		const roFileVals = menuValues(menuEntriesFor("file", "/work/ref-lib/Util.ssl", roots, true, { readOnly: true }));
		expect(roFileVals).toContain(OPEN);
		expect(roFileVals).toContain(COPY);
		expect(roFileVals).not.toContain(CUT);
		expect(roFileVals).not.toContain(PASTE);
		expect(roFileVals).not.toContain(RENAME);
		expect(roFileVals).not.toContain(TRASH);

		// Read-only subfolder: Find & Copy allowed; New file/folder, Cut, Paste, Rename, Trash excluded.
		const roDirVals = menuValues(menuEntriesFor("dir", "/work/ref-lib/src", roots, true, { readOnly: true }));
		expect(roDirVals).toContain(FIND_IN_FOLDER);
		expect(roDirVals).toContain(COPY);
		expect(roDirVals).not.toContain(NEW_FILE);
		expect(roDirVals).not.toContain(NEW_FOLDER);
		expect(roDirVals).not.toContain(CUT);
		expect(roDirVals).not.toContain(PASTE);
		expect(roDirVals).not.toContain(RENAME);
		expect(roDirVals).not.toContain(TRASH);

		// Secondary read-only workspace root row: offers Set as Primary, Toggle Read-Only ("Make Writable"), Rename Label, Add & Remove Folder, no New/Paste.
		const roRootEntries = menuEntriesFor("dir", "/work/ref-lib", roots, true, {
			workspaceFolder: { primary: false, readOnly: true, canRemove: true },
		});
		const roRootVals = menuValues(roRootEntries);
		expect(roRootVals).toContain(ADD_FOLDER_TO_WORKSPACE);
		expect(roRootVals).toContain(SET_PRIMARY_FOLDER);
		expect(roRootVals).toContain(TOGGLE_FOLDER_READONLY);
		expect(roRootVals).toContain(RENAME_FOLDER_LABEL);
		expect(roRootVals).toContain(REMOVE_FOLDER_FROM_WORKSPACE);
		expect(roRootVals).not.toContain(NEW_FILE);
		expect(roRootVals).not.toContain(PASTE);
		expect(roRootEntries.some((e) => typeof e === "object" && "label" in e && e.label === "Make Writable")).toBe(true);

		// Primary writable workspace root row: offers New file/folder, Paste, Toggle Read-Only ("Mark as Read-Only"), omits Set as Primary.
		const primRootEntries = menuEntriesFor("dir", "/work/app", roots, true, {
			workspaceFolder: { primary: true, readOnly: false, canRemove: true },
		});
		const primRootVals = menuValues(primRootEntries);
		expect(primRootVals).toContain(NEW_FILE);
		expect(primRootVals).toContain(NEW_FOLDER);
		expect(primRootVals).toContain(PASTE);
		expect(primRootVals).not.toContain(SET_PRIMARY_FOLDER);
		expect(primRootEntries.some((e) => typeof e === "object" && "label" in e && e.label === "Mark as Read-Only")).toBe(true);
	});

	test("explorerMoves allows cross-folder moves/copies across multi-root folders while protecting every workspace root", () => {
		const roots = ["/work/app", "/work/ref-lib"];
		expect(moveProblem("/work/app/a.ssl", "/work/ref-lib", roots)).toBe("");
		expect(copyProblem("/work/ref-lib/a.ssl", "/work/app", roots)).toBe("");
		expect(moveProblem("/work/ref-lib", "/work/app", roots)).toContain("workspace folder itself");
		expect(copyProblem("/work/app", "/work/ref-lib", roots)).toContain("workspace folder itself");
		expect(moveProblem("/outside/x.ssl", "/work/app", roots)).toContain("outside the workspace");
	});

	test("File menu includes New Window and Workspace cascading submenu while keeping <= 17 top-level rows, and recent formatter labels workspace files", () => {
		const fileMenu = MENU_BAR.find((m) => m.name === "File")!;
		const topNonSep = fileMenu.entries.filter((e) => e !== "separator");
		expect(topNonSep.length).toBeLessThanOrEqual(17);

		const wsSub = fileMenu.entries.find((e) => isBarSubmenu(e) && e.label === "Workspace");
		expect(wsSub).toBeDefined();
		const wsCmds = isBarSubmenu(wsSub!) ? flattenBarEntries(wsSub.entries).flatMap((e) => ("command" in e ? [e.command] : [])) : [];
		expect(wsCmds).toEqual([
			"open-workspace",
			"add-workspace-folder",
			"save-workspace-as",
			"manage-workspace-folders",
			"close-workspace",
		]);
		const fileCmds = flattenBarEntries(fileMenu.entries).flatMap((e) => ("command" in e ? [e.command] : []));
		expect(fileCmds).toContain("new-window");

		expect(formatRecentFolderItem("/home/alex/work/lims.ssl-workspace")).toEqual({
			label: "lims (Workspace)",
			hint: "~/work",
		});
		expect(formatRecentFolderItem("/home/alex/work/legacy.code-workspace")).toEqual({
			label: "legacy (Workspace)",
			hint: "~/work",
		});
	});

	test("all multi-root workspace badges, read-only pills, banners, and multi-repo headers pass WCAG AA (>= 4.5:1) across all 27 themes", () => {
		const allThemes = [
			...allOklchThemes().map((t) => ({
				name: t.name,
				s: {
					bg: t.studio.bg,
					sideBg: t.studio.sideBg,
					panelBg: t.studio.panelBg,
					statusBg: t.studio.statusBg,
					selected: t.studio.selected,
					strongFg: t.studio.strongFg,
					editorBg: t.studio.editorBg ?? t.studio.bg,
					editorStrong: t.studio.editorStrong ?? t.studio.strongFg,
					accent: t.studio.accent,
					warning: t.studio.warning,
					editorWarning: t.studio.editorWarning ?? t.studio.warning,
				},
			})),
			...(
				[
					["Classic Dark", dark],
					["Classic Light", light],
				] as const
			).map(([name, t]) => ({
				name,
				s: {
					bg: t.colors["editor.background"]!,
					sideBg: t.colors["sideBar.background"]!,
					panelBg: t.colors["panel.background"] ?? t.colors["sideBar.background"]!,
					statusBg: t.colors["statusBar.background"]!,
					selected: t.colors["list.activeSelectionBackground"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					editorBg: t.colors["editor.background"]!,
					editorStrong: t.colors["tab.activeForeground"]!,
					accent: t.colors["focusBorder"]!,
					warning: t.colors["editorWarning.foreground"]!,
					editorWarning: t.colors["editorWarning.foreground"]!,
				},
			})),
		];
		expect(allThemes.length).toBe(27);

		for (const { name, s } of allThemes) {
			expect(contrast(s.strongFg, mixSrgb(s.accent, 16, s.sideBg)), `${name} .ws-badge-primary`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.warning, 16, s.sideBg)), `${name} .ws-badge-ro`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mixSrgb(s.editorWarning, 16, s.editorBg)), `${name} .folio-readonly-pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.warning, 16, s.statusBg)), `${name} .status-readonly-pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.warning, 12, s.sideBg)), `${name} .panel-ro-banner`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, s.selected), `${name} .git-repo-hdr.active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.strongFg, 5, s.sideBg)), `${name} .git-repo-hdr.focused`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.strongFg, 3, s.sideBg)), `${name} .git-repo-section-head`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 16, s.panelBg)), `${name} .file-browser-root-pill.active / .welcome-recent-badge`).toBeGreaterThanOrEqual(TEXT);
		}
	});

	test("all editor views, LSP session, panels, and 3-scope settings wire read-only & multi-root guards cleanly", () => {
		expect(repoRead("src/view/lsp/session.ts")).toContain("workspaceFoldersFor");
		expect(repoRead("src/view/lsp/session.ts")).toContain("isPathReadOnly");
		expect(repoRead("src/view/editor/EditorGroup.tsx")).toContain("folio-readonly-pill");
		expect(repoRead("src/view/editor/CenterTabStrip.tsx")).toContain("tab-lock");
		expect(repoRead("src/view/StatusBar.tsx")).toContain("status-readonly-pill");
		expect(repoRead("src/view/editor/MarkdownLiveEditor.tsx")).toContain("isPathReadOnly(props.path)");
		expect(repoRead("src/view/editor/TableView.tsx")).toContain("isPathReadOnly(props.path)");
		expect(repoRead("src/view/blocks/BlocksView.tsx")).toContain("isPathReadOnly(props.path)");
		expect(repoRead("src/view/plan/PlanView.tsx")).toContain("isPathReadOnly(props.path)");
		expect(repoRead("src/view/editor/Review.tsx")).toContain("isPathReadOnly(targetFullPath())");
		expect(repoRead("src/view/panels/Explorer.tsx")).toContain("WorkspaceRootRow");
		expect(repoRead("src/view/panels/Git.tsx")).toContain("git-repos-list");
		expect(repoRead("src/view/panels/Git.tsx")).toContain("RepoChangesSection");
		expect(repoRead("src/view/panels/Git.tsx")).toContain("Source Control Repositories");
		expect(repoRead("src/view/panels/Git.tsx")).toContain("git-repo-section-head");
		expect(repoRead("src/view/commands.ts")).toContain("export async function gitSwitchBranchForRepo(");
		expect(repoRead("src/view/commands.ts")).toContain("export async function gitStashForRepo(");
		expect(repoRead("src/view/panels/Search.tsx")).toContain("skippedReadOnly");
		expect(repoRead("src/view/panels/History.tsx")).toContain("isReadOnlyFile");
		expect(repoRead("src/view/Settings.tsx")).toContain("settings-folder-select");
		expect(repoRead("src/view/settings/SettingsJsonEditor.tsx")).toContain("props.folderRoot");
		expect(repoRead("src/view/style.css")).not.toMatch(/\.ws-badge[\s\S]{0,400}#[0-9a-fA-F]{3,8}/);
	});
});
