// What the window can do without until it is drawn (ADR 0136). Nothing here may be named by a plain import anywhere in
// the view: that puts it back into the first page, which test/firstPage.test.ts sees.
import { untrack } from "solid-js";
import { isTablePath } from "../shared/csv";
import { lateView, piece, type Piece } from "./late";
import { isPlanPath } from "./plan/model";
import { isMarkdown } from "./project";
import { editorMode } from "./state";

// In the order in which they come when nobody asks for one: first what a command needs.
const settings = piece(() => import("./Settings"));
export const agentPiece = piece(() => import("./agent/Agent"));
const customizations = piece(() => import("./settings/CustomizationsView"));
export const terminalPiece = piece(() => import("./panels/Terminal"));
const documents = piece(() => import("./editor/MarkdownLiveEditor"));
const inspector = piece(() => import("./panels/MarkdownInspector"));
const tables = piece(() => import("./editor/TableView"));
const plans = piece(() => import("./plan/PlanView"));
const blocks = piece(() => import("./blocks/BlocksView"));
const docs = piece(() => import("./panels/Docs"));
const git = piece(() => import("./panels/Git"));
const history = piece(() => import("./panels/History"));
const health = piece(() => import("./panels/Health"));
const debug = piece(() => import("./panels/Debug"));
const debugConsole = piece(() => import("./panels/DebugConsole"));

export const SettingsView = lateView(settings, (m) => m.SettingsView);
export const SettingsDialog = lateView(settings, (m) => m.SettingsDialog, true);
export const AgentPanel = lateView(agentPiece, (m) => m.AgentPanel);
export const CustomizationsView = lateView(customizations, (m) => m.CustomizationsView);
export const CustomizationsHost = lateView(customizations, (m) => m.CustomizationsHost, true);
export const Terminal = lateView(terminalPiece, (m) => m.Terminal);
export const TerminalHeaderActions = lateView(terminalPiece, (m) => m.TerminalHeaderActions, true);
export const MarkdownLiveEditor = lateView(documents, (m) => m.MarkdownLiveEditor);
export const MarkdownInspector = lateView(inspector, (m) => m.MarkdownInspector);
export const TableView = lateView(tables, (m) => m.TableView);
export const PlanView = lateView(plans, (m) => m.PlanView);
export const BlocksView = lateView(blocks, (m) => m.BlocksView);
export const Docs = lateView(docs, (m) => m.Docs);
export const GitPanel = lateView(git, (m) => m.GitPanel);
export const History = lateView(history, (m) => m.History);
export const Health = lateView(health, (m) => m.Health);
export const DebugPanel = lateView(debug, (m) => m.DebugPanel);
export const DebugConsole = lateView(debugConsole, (m) => m.DebugConsole);
export const DebugConsoleHeaderActions = lateView(debugConsole, (m) => m.DebugConsoleHeaderActions, true);

/** Brings what shows this file, if it is not here. */
export function viewOf(path: string): Promise<unknown> | undefined {
	const inBlocks = () => [0, 1].some((group) => editorMode(path, group) === "blocks");
	const from: Piece<object> | null = isPlanPath(path) ? plans : isMarkdown(path) ? documents : isTablePath(path) ? tables : inBlocks() ? blocks : null;
	return from && !untrack(from.now) ? from.load() : undefined;
}
