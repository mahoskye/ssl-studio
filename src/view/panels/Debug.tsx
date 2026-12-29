// VS Code-style Run & Debug sidebar panel (ADR 0032 & ADR 0055):
// target/procedure/backend picker, auto-discovered parameters & SQL fixtures,
// live/trace-replay stepping toolbar, Variables tree, Watch, Call Stack, and Breakpoints.
import { createEffect, createMemo, createSignal, flush, For, Show, snapshot, untrack } from "solid-js";
import {
	extractSqlPlaceholders,
	type DebugBackendKind,
	type DebugParamInput,
	type DebugParamType,
	type DebugTargetKind,
	type DebugVariable,
} from "../../shared/debugProtocol";
import { isDataSourceName } from "../../shared/lexicalTokens";
import { baseName } from "../../shared/paths";
import { splitAtLine } from "../../shared/sqlDataSource";
import { backend } from "../backend";
import { openSettings } from "../commands";
import {
	registerProcedureKnown,
	autoDebugBackend,
	cachedDataSourceSqlStartLine,
	clearSessionAuthSecret,
	confirmClearAllBreakpoints,
	continueDebug,
	debug,
	debugWorkspaceEpoch,
	discoverLiveWorkspaceFixtures,
	dismissDebugError,
	effectiveDebugBackend,
	fixturesFor,
	getCachedDebugSymbols,
	hasSessionAuthSecret,
	isDebugActiveReactive,
	isDebugLaunchPending,
	isRunnablePath,
	isSqlDataSourcePath,
	isSqlPath,
	launchDebug,
	pauseDebug,
	promptAddWatch,
	removeBreakpoint,
	removeWatch,
	replayJumpDebug,
	saveRecentParams,
	selectDebugFrame,
	setBreakpointEnabled,
	setCachedDebugSymbols,
	setDebug,
	setSelectedFixtures,
	stepBackDebug,
	stepIntoDebug,
	stepOutDebug,
	stepOverDebug,
	stopDebug,
	testDebugHealth,
	toggleVariableExpand,
} from "../debug/store";
import { browseWorkspaceFile } from "../dialogs";
import { flushActiveDebugMarks } from "../editor/debugMarks";
import { monaco } from "../editor/monaco";
import { Icon } from "../Icon";
import { lspReadyEpoch, session } from "../lsp/session";
import { activePath, canonical, documents, folderForPath, isInsideWorkspace, isMultiRootWorkspace, notify, openFile, relativeInWorkspace, state, workspaceFolders, workspaceResetEpoch } from "../state";
import { symbols, symbolsReadyPath } from "./Objects";

const PARAM_TYPES: readonly DebugParamType[] = ["string", "number", "boolean", "date", "null", "json"];
const MAX_VAR_DEPTH = 8;

type ParamRow = DebugParamInput & { id: string };
let nextParamRowId = 1;
const makeParamRow = (p: DebugParamInput): ParamRow => ({ ...p, id: `pr_${nextParamRowId++}` });
const stripParamRow = ({ id: _id, ...rest }: ParamRow): DebugParamInput => rest;

/** Computes the compact folder/directory hint (excluding basename) shown alongside filenames in Debug rows (C2-D12). */
export function debugDirHint(path: string, rel: string): string {
	const name = baseName(path);
	if (rel === name) return "";
	return rel.endsWith(`/${name}`) ? rel.slice(0, -(name.length + 1)) : rel;
}

function targetKindFor(path: string): DebugTargetKind {
	if (isDataSourceName(path)) return "datasource";
	if (isSqlPath(path)) return "sql";
	return "script";
}

export function nextVarTreeFocusIndex(currentIdx: number, itemCount: number, delta: "up" | "down" | "home" | "end"): number {
	if (itemCount <= 0 || currentIdx < 0) return -1;
	if (delta === "up") return Math.max(0, currentIdx - 1);
	if (delta === "down") return Math.min(itemCount - 1, currentIdx + 1);
	if (delta === "home") return 0;
	return itemCount - 1;
}

function moveTreeFocus(currentEl: HTMLElement, delta: "up" | "down" | "home" | "end") {
	const tree = currentEl.closest('[role="tree"]');
	if (!tree) return;
	const items = Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]'));
	const idx = items.indexOf(currentEl);
	const nextIdx = nextVarTreeFocusIndex(idx, items.length, delta);
	if (nextIdx >= 0) items[nextIdx]?.focus();
}

let targetPickSeq = 0;

/** Opens the workspace file browser to pin a runnable target, aborting if a workspace switch/reset occurs while open (C3-D2). */
export async function pickDebugTargetFile(): Promise<boolean> {
	const ws = snapshot(state).workspace;
	const r = ws?.root ?? "";
	const key = ws?.id ?? ws?.root ?? "";
	if (!r || !key) return false;
	const startWsEpoch = workspaceResetEpoch();
	const startDbgEpoch = debugWorkspaceEpoch();
	const myPickSeq = ++targetPickSeq;
	const picked = await browseWorkspaceFile({
		title: "Select Script, Data Source, or SQL File to Debug",
		root: r,
	});
	const curWsAfterPick = snapshot(state).workspace;
	const curKeyAfterPick = curWsAfterPick?.id ?? curWsAfterPick?.root ?? "";
	if (
		!picked ||
		myPickSeq !== targetPickSeq ||
		curKeyAfterPick !== key ||
		workspaceResetEpoch() !== startWsEpoch ||
		debugWorkspaceEpoch() !== startDbgEpoch
	) {
		return false;
	}
	if (!isRunnablePath(picked.path)) {
		notify("Choose an .ssl, .srvscr, .ds, or .sql file.", "error");
		return false;
	}
	if (!isInsideWorkspace(picked.path, curWsAfterPick)) return false;
	await openFile(picked.path);
	const curWsAfterOpen = snapshot(state).workspace;
	const curKeyAfterOpen = curWsAfterOpen?.id ?? curWsAfterOpen?.root ?? "";
	if (
		myPickSeq !== targetPickSeq ||
		curKeyAfterOpen !== key ||
		workspaceResetEpoch() !== startWsEpoch ||
		debugWorkspaceEpoch() !== startDbgEpoch ||
		!isInsideWorkspace(picked.path, curWsAfterOpen)
	) {
		return false;
	}
	const opened = documents.get(canonical(picked.path));
	if (!opened || opened.binary || opened.model.isDisposed()) {
		notify("Could not open the selected file as a text document.", "error");
		return false;
	}
	setDebug((s) => {
		s.pinnedTarget = picked.path;
	});
	return true;
}

export type DebugParamsController = {
	params: () => ParamRow[];
	readLatestParams: () => ParamRow[];
	updateParamById: (id: string, patch: Partial<DebugParamInput>) => void;
	removeParamById: (id: string) => void;
	addParam: () => void;
};

/**
 * Reactive parameter-form controller shared by `DebugPanel` and unit tests:
 * auto-populates from LSP `:PARAMETERS` / SQL placeholders + persisted drafts and clears
 * `locallyEditedKeys` on BOTH workspace switches and same-Primary full resets (C3-D5).
 */
export function createDebugParamsController(deps: {
	wsKey: () => string;
	targetPath: () => string | null;
	isTargetOpenInTabs: () => boolean;
	symbolsReady: () => boolean;
	targetParamKey: () => string;
	procedures: () => { name: string; params: string[]; line: number }[];
	topLevelParams: () => string[];
	closedPinnedSql: () => { path: string; text: string } | null;
	docEditTick: () => number;
}): DebugParamsController {
	const [params, setParams] = createSignal<ParamRow[]>([]);
	let lastWsKey = "";
	let lastResetVer = -1;
	let lastParamKey = "";
	let lastHydration = -1;
	const locallyEditedKeys = new Set<string>();

	// Auto-populate parameter form from LSP `:PARAMETERS` (procedure or top-level) or SQL `?param?` + persisted drafts.
	createEffect(
		() => {
			const p = deps.targetPath();
			return [
				deps.wsKey(),
				debug.workspaceResetVersion,
				p,
				deps.isTargetOpenInTabs(),
				p ? isSqlDataSourcePath(p) : false,
				deps.symbolsReady(),
				debug.selectedProcedure,
				deps.targetParamKey(),
				debug.hydrationVersion,
				deps.procedures(),
				deps.topLevelParams(),
				deps.closedPinnedSql(),
				deps.docEditTick(),
			] as const;
		},
		([curWsKey, curResetVer, p, isOpen, isSql, ready, proc, key, hv, procs, topParams, closedSql]) => {
			if (curWsKey !== lastWsKey || curResetVer !== lastResetVer) {
				lastWsKey = curWsKey;
				lastResetVer = curResetVer;
				lastParamKey = "";
				lastHydration = -1;
				locallyEditedKeys.clear();
			}
			if (!p) {
				lastParamKey = "";
				lastHydration = hv;
				setParams([]);
				return;
			}
			const sameKey = key === lastParamKey;
			// Do not wipe active parameter rows while LSP symbols are transiently reloading for the same target/procedure,
			// but still apply late workspace SQLite hydration (`hv !== lastHydration`) even if LSP is unready.
			if (!isSql && !ready && sameKey && hv === lastHydration) return;
			const saved = snapshot(debug).recentParams[key] ?? [];
			const savedByName = new Map(saved.map((item) => [item.name.toLowerCase(), item]));
			let discovered: string[] = [];
			if (isSql) {
				const canonP = canonical(p);
				const doc = isOpen ? documents.get(canonP) : undefined;
				let text =
					doc && !doc.binary && !doc.model.isDisposed()
						? doc.model.getValue()
						: closedSql && closedSql.path === canonP
							? closedSql.text
							: "";
				const sqlLine =
					doc && typeof doc.sqlBodyLine === "number"
						? doc.sqlBodyLine
						: cachedDataSourceSqlStartLine(p);
				if (typeof sqlLine === "number" && sqlLine > 0) {
					text = splitAtLine(text, sqlLine).body;
				} else if (isDataSourceName(p) && /^\s*\/\*/.test(text) && !text.includes("*/")) {
					// Skip leading SSL `;`-terminated header banner comments (`/* ...;`) when LSP sqlBodyLine is unavailable (offline/cold pinned .ds).
					let idx = 0;
					while (idx < text.length) {
						while (idx < text.length && /\s/.test(text[idx]!)) idx++;
						if (text[idx] === "/" && text[idx + 1] === "*") {
							const semi = text.indexOf(";", idx + 2);
							if (semi >= 0) {
								idx = semi + 1;
								continue;
							}
						}
						break;
					}
					text = text.slice(idx);
				}
				discovered = extractSqlPlaceholders(text);
			} else if (proc) {
				discovered = procs.find((pr) => pr.name === proc)?.params ?? [];
			} else {
				discovered = topParams;
			}

			const sameHydration = hv === lastHydration;
			const hasLocalEdits = locallyEditedKeys.has(key);
			lastParamKey = key;
			lastHydration = hv;

			// Rebuild cleanly when switching file/procedure, or when workspace hydration completes before any local edit.
			if (!sameKey || (!sameHydration && !hasLocalEdits)) {
				const fresh: ParamRow[] = [];
				const seen = new Set<string>();
				for (const name of discovered) {
					const low = name.toLowerCase();
					if (seen.has(low)) continue;
					seen.add(low);
					const persisted = savedByName.get(low);
					fresh.push(makeParamRow(persisted ? { ...persisted } : { name, type: "string", value: "" }));
				}
				for (const item of saved) {
					const low = item.name.toLowerCase();
					if (seen.has(low)) continue;
					seen.add(low);
					fresh.push(makeParamRow({ ...item }));
				}
				setParams(fresh);
				return;
			}

			// Same target (live code edits or late hydration after user already typed): preserve live row IDs & values!
			const prevRows = untrack(params);
			const discoveredSet = new Set(discovered.map((n) => n.toLowerCase()));
			const merged: ParamRow[] = [];
			const seen = new Set<string>();
			for (const row of prevRows) {
				const low = row.name.toLowerCase();
				if (
					!hasLocalEdits &&
					!discoveredSet.has(low) &&
					!savedByName.has(low) &&
					row.value === "" &&
					row.type === "string"
				) {
					continue;
				}
				seen.add(low);
				merged.push(row);
			}
			for (const name of discovered) {
				const low = name.toLowerCase();
				if (seen.has(low)) continue;
				seen.add(low);
				const persisted = savedByName.get(low);
				merged.push(makeParamRow(persisted ? { ...persisted } : { name, type: "string", value: "" }));
			}
			if (!sameHydration && hasLocalEdits) {
				for (const item of saved) {
					const low = item.name.toLowerCase();
					if (seen.has(low)) continue;
					seen.add(low);
					merged.push(makeParamRow({ ...item }));
				}
			}
			setParams(merged);
		},
	);

	const readLatestParams = (): ParamRow[] => {
		let latest: ParamRow[] = [];
		setParams((prev) => {
			latest = prev;
			return prev;
		});
		return latest;
	};

	const updateParamById = (id: string, patch: Partial<DebugParamInput>) => {
		let next: ParamRow[] = [];
		setParams((prev) => {
			next = prev.map((p) => {
				if (p.id !== id) return p;
				const updated = { ...p, ...patch };
				if (patch.type === "null") updated.value = "";
				else if (patch.type === "boolean" && !/^(?:true|false)$/i.test(updated.value.trim())) updated.value = "false";
				return updated;
			});
			return next;
		});
		const key = deps.targetParamKey();
		if (key) {
			locallyEditedKeys.add(key);
			saveRecentParams(key, next.map(stripParamRow), false);
		}
	};

	const removeParamById = (id: string) => {
		let next: ParamRow[] = [];
		setParams((prev) => {
			next = prev.filter((p) => p.id !== id);
			return next;
		});
		const key = deps.targetParamKey();
		if (key) {
			locallyEditedKeys.add(key);
			saveRecentParams(key, next.map(stripParamRow), true);
		}
	};

	const addParam = () => {
		let next: ParamRow[] = [];
		setParams((prev) => {
			const used = new Set(prev.map((p) => p.name.toLowerCase()));
			let n = prev.length + 1;
			while (used.has(`parg${n}`)) n++;
			next = [...prev, makeParamRow({ name: `pArg${n}`, type: "string", value: "" })];
			return next;
		});
		const key = deps.targetParamKey();
		if (key) {
			locallyEditedKeys.add(key);
			saveRecentParams(key, next.map(stripParamRow), true);
		}
	};

	return { params, readLatestParams, updateParamById, removeParamById, addParam };
}

function VariableTreeNodes(props: {
	list: DebugVariable[];
	depth: number;
	prefix: string;
	ancestors: ReadonlySet<number>;
	activeKey: () => string | null;
	onFocusKey: (key: string) => void;
}) {
	return (
		<For each={props.list}>
			{(v, idx) => {
				const expandable = () => v.variablesReference > 0 && props.depth < MAX_VAR_DEPTH && !props.ancestors.has(v.variablesReference);
				const expanded = () => expandable() && Boolean(debug.expandedRefs[v.variablesReference]);
				const children = () => debug.variables[v.variablesReference] ?? [];
				const childAncestors = () => {
					const next = new Set(props.ancestors);
					if (v.variablesReference > 0) next.add(v.variablesReference);
					return next;
				};
				const nodeKey = () => `${props.prefix}/${idx()}:${v.name}`;
				const isFocused = () => props.activeKey() === nodeKey();
				return (
					<div
						class="debug-var-item"
						role="treeitem"
						aria-level={props.depth + 2}
						aria-expanded={expandable() ? (expanded() ? "true" : "false") : undefined}
						tabindex={isFocused() ? 0 : -1}
						onFocus={(e) => {
							if (e.target === e.currentTarget) props.onFocusKey(nodeKey());
						}}
						onKeyDown={(e) => {
							if (e.target !== e.currentTarget) return;
							if (e.key === "ArrowDown") {
								e.preventDefault();
								moveTreeFocus(e.currentTarget, "down");
								return;
							}
							if (e.key === "ArrowUp") {
								e.preventDefault();
								moveTreeFocus(e.currentTarget, "up");
								return;
							}
							if (e.key === "Home") {
								e.preventDefault();
								moveTreeFocus(e.currentTarget, "home");
								return;
							}
							if (e.key === "End") {
								e.preventDefault();
								moveTreeFocus(e.currentTarget, "end");
								return;
							}
							if (e.key === "ArrowRight") {
								if (!expandable()) return;
								e.preventDefault();
								if (!expanded()) {
									void toggleVariableExpand(v.variablesReference);
								} else {
									e.currentTarget.querySelector<HTMLElement>(':scope > [role="group"] > [role="treeitem"]')?.focus();
								}
								return;
							}
							if (e.key === "ArrowLeft") {
								if (expandable() && expanded()) {
									e.preventDefault();
									void toggleVariableExpand(v.variablesReference);
									return;
								}
								const parentItem = e.currentTarget.parentElement?.closest<HTMLElement>('[role="treeitem"]');
								if (parentItem) {
									e.preventDefault();
									parentItem.focus();
								}
								return;
							}
							if (expandable() && (e.key === "Enter" || e.key === " ")) {
								e.preventDefault();
								void toggleVariableExpand(v.variablesReference);
							}
						}}
					>
						<div
							class={["debug-var-row", { expandable: expandable() }]}
							style={{ "padding-left": `${8 + props.depth * 14}px` }}
							onClick={(e) => {
								e.stopPropagation();
								props.onFocusKey(nodeKey());
								if (expandable()) void toggleVariableExpand(v.variablesReference);
							}}
						>
							<span class="debug-var-caret">
								<Show when={expandable()}>
									<Icon name={expanded() ? "chevron-down" : "chevron-right"} />
								</Show>
							</span>
							<span class="debug-var-name">{v.name}</span>
							<span class="debug-var-sep">:</span>
							<span class="debug-var-val" title={v.value}>{v.value}</span>
							<Show when={v.type}>
								<span class="debug-var-type">{v.type}</span>
							</Show>
						</div>
						<Show when={expandable() && expanded() && children().length > 0}>
							<div role="group">
								<VariableTreeNodes
									list={children()}
									depth={props.depth + 1}
									prefix={nodeKey()}
									ancestors={childAncestors()}
									activeKey={props.activeKey}
									onFocusKey={props.onFocusKey}
								/>
							</div>
						</Show>
					</div>
				);
			}}
		</For>
	);
}

/** How long a run waits for the procedures of its script. */
const PROCEDURES_MS = 10_000;

export function DebugPanel() {
	const [allFixtures, setAllFixtures] = createSignal<string[]>([]);
	const [fixturesLoaded, setFixturesLoaded] = createSignal(false);
	const [pinnedSymbols, setPinnedSymbols] = createSignal<monaco.languages.DocumentSymbol[]>([]);
	const [pinnedSymbolsReadyPath, setPinnedSymbolsReadyPath] = createSignal<string | null>(null);
	const [closedPinnedSql, setClosedPinnedSql] = createSignal<{ path: string; text: string } | null>(null);
	const [docEditTick, setDocEditTick] = createSignal(0);
	const [focusedVarKey, setFocusedVarKey] = createSignal<string | null>(null);
	let procSelectEl: HTMLSelectElement | undefined;
	const [openSections, setOpenSections] = createSignal({
		params: true,
		fixtures: false,
		variables: true,
		watch: true,
		stack: true,
		breakpoints: true,
	});
	const toggleSec = (k: keyof ReturnType<typeof openSections>) => setOpenSections((s) => ({ ...s, [k]: !s[k] }));

	const visibleVarKeys = createMemo(() => {
		const keys: string[] = [];
		const walk = (list: DebugVariable[], prefix: string, depth: number, ancestors: ReadonlySet<number>) => {
			for (let i = 0; i < list.length; i++) {
				const v = list[i]!;
				const k = `${prefix}/${i}:${v.name}`;
				keys.push(k);
				if (
					v.variablesReference > 0 &&
					depth < MAX_VAR_DEPTH &&
					!ancestors.has(v.variablesReference) &&
					debug.expandedRefs[v.variablesReference]
				) {
					const next = new Set(ancestors);
					next.add(v.variablesReference);
					walk(debug.variables[v.variablesReference] ?? [], k, depth + 1, next);
				}
			}
		};
		for (let si = 0; si < debug.scopes.length; si++) {
			const sc = debug.scopes[si]!;
			const scopeKey = `s${si}`;
			keys.push(scopeKey);
			if (sc.variablesReference <= 0 || !debug.expandedRefs[sc.variablesReference]) continue;
			const rootAnc = new Set<number>([sc.variablesReference]);
			walk(debug.variables[sc.variablesReference] ?? [], scopeKey, 0, rootAnc);
		}
		return keys;
	});

	const activeVarKey = createMemo<string | null>(() => {
		const keys = visibleVarKeys();
		if (!keys.length) return null;
		const cur = focusedVarKey();
		return cur && keys.includes(cur) ? cur : keys[0]!;
	});

	const root = () => state.workspace?.root ?? "";
	const wsKey = () => state.workspace?.id ?? state.workspace?.root ?? "";

	// Active runnable target: pinned target (if still runnable and in workspace), else active editor file if runnable.
	const isRunnableNonBinary = (p: string | null): p is string => {
		if (!p || !isRunnablePath(p)) return false;
		const doc = documents.get(canonical(p));
		return !doc?.binary;
	};
	const targetPath = createMemo(() => {
		const pinned = debug.pinnedTarget;
		if (pinned && isInsideWorkspace(pinned) && isRunnableNonBinary(pinned)) return pinned;
		const cur = activePath();
		return isRunnableNonBinary(cur) ? cur : null;
	});

	const targetKind = createMemo<DebugTargetKind | null>(() => {
		const p = targetPath();
		return p ? targetKindFor(p) : null;
	});

	// Tracks whether `targetPath()` is currently open in any editor tab (updates synchronously BEFORE `closeTab` disposes `doc`).
	const isTargetOpenInTabs = createMemo(() => {
		const p = targetPath();
		if (!p) return false;
		const canonP = canonical(p);
		return state.groups.some((g) => g.tabs.includes(canonP));
	});

	const backendKind = createMemo<DebugBackendKind>(() => effectiveDebugBackend(targetPath()));

	// Cache ready active-tab LSP symbols per workspace file (shared with store.ts rename/delete hooks).
	createEffect(
		() => [root(), symbolsReadyPath(), symbols()] as const,
		([r, readyP, syms]) => {
			if (r && readyP) {
				setCachedDebugSymbols(readyP, syms);
			}
		},
	);

	// When a pinned target isn't the currently focused tab, fetch its LSP symbols directly (refreshing on
	// LSP restarts, background-tab reloads, and closed-file disk edits/discards) so procedures & `:PARAMETERS`
	// stay accurate without wiping `selectedProcedure` while loads are in flight.
	createEffect(
		() => {
			const p = targetPath();
			const curActive = activePath();
			const isOpen = isTargetOpenInTabs();
			const isSql = p ? isSqlDataSourcePath(p) : false;
			const isInactivePinnedSsl = Boolean(p && !isSql && (!curActive || canonical(p) !== canonical(curActive)));
			const revision = isInactivePinnedSsl ? (isOpen ? docEditTick() : state.treeVersion) : 0;
			return [root(), p, curActive, isOpen, isSql, state.lsp.state, lspReadyEpoch(), revision] as const;
		},
		([r, p, curActive, isOpen, isSql, lspState, readyEpoch]) => {
			if (!p || isSql) {
				setPinnedSymbols([]);
				setPinnedSymbolsReadyPath(null);
				return;
			}
			const canonP = canonical(p);
			if (curActive && canonP === canonical(curActive)) {
				setPinnedSymbols([]);
				setPinnedSymbolsReadyPath(null);
				return;
			}
			const cached = getCachedDebugSymbols<monaco.languages.DocumentSymbol>(canonP);
			const doc = isOpen ? documents.get(canonP) : undefined;
			if (!doc || doc.binary || doc.model.isDisposed()) {
				// Pinned script tab is closed: seed from cache and refresh from on-disk text via LSP scratchSymbols
				// so discarded unsaved edits or external/Agent disk changes never leave stale procedures selected.
				setPinnedSymbols(cached ?? []);
				if (!r || lspState !== "running" || readyEpoch <= 0) {
					setPinnedSymbolsReadyPath(null);
					return;
				}
				setPinnedSymbolsReadyPath(null);
				let stale = false;
				void backend
					.read(p)
					.then(async (res) => {
						if (stale) return;
						if (res.binary) {
							setCachedDebugSymbols(canonP, []);
							setPinnedSymbols([]);
							setPinnedSymbolsReadyPath(canonP);
							return;
						}
						const resolved = (await session.scratchSymbols(res.text)) ?? [];
						if (stale) return;
						setCachedDebugSymbols(canonP, resolved);
						setPinnedSymbols(resolved);
						setPinnedSymbolsReadyPath(canonP);
					})
					.catch(() => {
						if (stale) return;
						setPinnedSymbols(cached ?? []);
						setPinnedSymbolsReadyPath(null);
					});
				return () => {
					stale = true;
				};
			}
			// Seed immediately from cache to avoid flicker while marking symbols loading until LSP responds.
			if (cached) setPinnedSymbols(cached);
			setPinnedSymbolsReadyPath(null);
			let stale = false;
			void session
				.documentSymbols(doc.model)
				.then((list) => {
					if (stale || doc.model.isDisposed()) return;
					const resolved = list ?? [];
					if (r) setCachedDebugSymbols(canonP, resolved);
					setPinnedSymbols(resolved);
					setPinnedSymbolsReadyPath(canonP);
				})
				.catch(() => {
					if (stale) return;
					// Never mark failed/restarting LSP loads as ready so existing procedure selections aren't wiped.
					setPinnedSymbols(cached ?? []);
					setPinnedSymbolsReadyPath(null);
				});
			return () => {
				stale = true;
			};
		},
	);

	// Read disk text for a closed pinned `.sql` / SQL `.ds` target so `?param?` placeholders remain accurate
	// (including right after discarding unsaved changes or closing a background tab).
	createEffect(
		() => {
			const p = targetPath();
			return [root(), debug.workspaceResetVersion, p, isTargetOpenInTabs(), p ? isSqlDataSourcePath(p) : false, state.treeVersion] as const;
		},
		([r, _rv, p, isOpen, isSql]) => {
			if (!r || !p || !isSql) {
				setClosedPinnedSql(null);
				return;
			}
			const canonP = canonical(p);
			const doc = isOpen ? documents.get(canonP) : undefined;
			if (doc && !doc.binary && !doc.model.isDisposed()) {
				setClosedPinnedSql(null);
				return;
			}
			let stale = false;
			void backend.read(p).then(
				(res) => {
					if (!stale && !res.binary) setClosedPinnedSql({ path: canonP, text: res.text });
				},
				() => {
					if (!stale) setClosedPinnedSql(null);
				},
			);
			return () => {
				stale = true;
			};
		},
	);

	// Track live edits in the target document (debounced) so SQL `?param?` placeholders stay current.
	createEffect(
		() => [targetPath(), isTargetOpenInTabs(), state.kindVersion] as const,
		([p, isOpen]) => {
			if (!p || !isOpen) return;
			const doc = documents.get(canonical(p));
			if (!doc || doc.binary || doc.model.isDisposed()) return;
			setDocEditTick((n) => n + 1);
			let timer: ReturnType<typeof setTimeout> | undefined;
			const sub = doc.model.onDidChangeContent(() => {
				clearTimeout(timer);
				timer = setTimeout(() => setDocEditTick((n) => n + 1), 300);
			});
			return () => {
				clearTimeout(timer);
				sub.dispose();
			};
		},
	);

	const symbolsReady = createMemo(() => {
		const p = targetPath();
		if (!p || isSqlDataSourcePath(p)) return true;
		const canonP = canonical(p);
		const curActive = activePath();
		if (curActive && canonP === canonical(curActive)) return symbolsReadyPath() === canonP;
		return pinnedSymbolsReadyPath() === canonP;
	});

	const targetSymbols = createMemo<monaco.languages.DocumentSymbol[]>(() => {
		const p = targetPath();
		if (!p || isSqlDataSourcePath(p)) return [];
		const curActive = activePath();
		if (curActive && canonical(p) === canonical(curActive)) return symbols();
		return pinnedSymbols();
	});

	// Procedures discovered via starlims-lsp document symbols for the target SSL file.
	const procedures = createMemo(() => {
		const p = targetPath();
		if (!p || targetKind() !== "script") return [] as { name: string; params: string[]; line: number }[];
		const out: { name: string; params: string[]; line: number }[] = [];
		const walk = (list: monaco.languages.DocumentSymbol[]) => {
			for (const s of list) {
				if (s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method) {
					const procParams = (s.children ?? []).filter((c) => c.detail === "parameter").map((c) => c.name);
					out.push({ name: s.name, params: procParams, line: s.selectionRange.startLineNumber });
				}
				if (s.children?.length) walk(s.children);
			}
		};
		walk(targetSymbols());
		return out;
	});

	const serverComes = () => state.lsp.state === "running" || state.lsp.state === "starting";
	/** The language server has yet to say which procedures there are. */
	const readsProcedures = createMemo(() => procedures().length === 0 && !symbolsReady() && serverComes());
	/** A procedure that was chosen before, while there is no list it could be in. */
	const unlistedProcedure = createMemo(() => (procedures().length === 0 ? debug.selectedProcedure : ""));

	// Top-level `:PARAMETERS` symbols (standard in STARLIMS server scripts and SSL-mode `.ds` files).
	const topLevelParams = createMemo(() => {
		const out: string[] = [];
		for (const s of targetSymbols()) {
			if (s.detail === "parameter") out.push(s.name);
		}
		return out;
	});

	// Keep debug.selectedProcedure + selectedProcedurePath synced to available procedures for the active script.
	// Wait for `symbolsReady()` before clearing/resetting an existing choice so async LSP reloads never wipe it.
	createEffect(
		() => [targetPath(), targetKind(), symbolsReady(), procedures(), topLevelParams()] as const,
		([p, kind, ready, procs, topParams]) => {
			if (!p || kind !== "script") {
				const snap = snapshot(debug);
				if (snap.selectedProcedure || snap.selectedProcedurePath !== null || snap.selectedProcedureTopLevelPath !== null) {
					setDebug((s) => {
						s.selectedProcedure = "";
						s.selectedProcedurePath = null;
						s.selectedProcedureTopLevelPath = null;
					});
				}
				return;
			}
			const canonP = canonical(p);
			const snap = snapshot(debug);
			if (snap.selectedProcedurePath === canonP) {
				if (!ready) return;
				if (snap.selectedProcedure && procs.some((pr) => pr.name === snap.selectedProcedure)) return;
				if (snap.selectedProcedure === "" && (snap.selectedProcedureTopLevelPath === canonP || topParams.length > 0)) return;
			}
			const next = topParams.length > 0 ? "" : (procs[0]?.name ?? "");
			const nextTopLevelPath = snap.selectedProcedurePath === canonP ? snap.selectedProcedureTopLevelPath : null;
			if (
				snap.selectedProcedure !== next ||
				snap.selectedProcedurePath !== canonP ||
				snap.selectedProcedureTopLevelPath !== nextTopLevelPath
			) {
				setDebug((s) => {
					s.selectedProcedure = next;
					s.selectedProcedurePath = canonP;
					s.selectedProcedureTopLevelPath = nextTopLevelPath;
				});
			}
		},
	);

	// Sync native <select> value after procedure options update so the UI never displays a stale item.
	createEffect(
		() => [debug.selectedProcedure, procedures(), readsProcedures(), unlistedProcedure()] as const,
		([sel]) => {
			if (procSelectEl && procSelectEl.value !== sel) {
				procSelectEl.value = sel;
			}
		},
	);

	// The .sql files of the schema folders of all open folders (C2-D4), and those of them this backend may be given.
	const availableFixtures = createMemo(() => fixturesFor(backendKind(), allFixtures()));
	const fixtureFolderSig = createMemo(() => workspaceFolders().map((f) => canonical(f.path)).join("\n"));
	createEffect(
		() => [root(), debug.workspaceResetVersion, fixtureFolderSig(), state.treeVersion, state.project?.schema] as const,
		([r, _rv, _fs, _tv, projSchema]) => {
			if (!r) {
				setAllFixtures([]);
				setFixturesLoaded(true);
				return;
			}
			setFixturesLoaded(false);
			const schemaDir = projSchema || "schema";
			const ws = snapshot(state).workspace;
			let stale = false;
			void discoverLiveWorkspaceFixtures(ws, schemaDir).then(
				(sqls) => {
					if (stale) return;
					setAllFixtures(sqls);
					setFixturesLoaded(true);
				},
				() => {
					if (!stale) {
						setAllFixtures([]);
						setFixturesLoaded(true);
					}
				},
			);
			return () => {
				stale = true;
			};
		},
	);

	const targetParamKey = createMemo(() => {
		const p = targetPath();
		return p ? `${canonical(p)}::${debug.selectedProcedure}` : "";
	});

	const { params, readLatestParams, updateParamById, removeParamById, addParam } = createDebugParamsController({
		wsKey,
		targetPath,
		isTargetOpenInTabs,
		symbolsReady,
		targetParamKey,
		procedures,
		topLevelParams,
		closedPinnedSql,
		docEditTick,
	});

	const pickTargetFile = () => void pickDebugTargetFile();

	/** The files ticked by hand, or null while nobody has: then all are. */
	const tickedByHand = createMemo(() => debug.selectedFixtures && new Set(debug.selectedFixtures.map((f) => canonical(f))));
	const isFixtureChecked = (fixturePath: string) => tickedByHand()?.has(canonical(fixturePath)) ?? true;
	// The ticked files that are listed and still there: what a run is given.
	const activeFixtures = createMemo<string[]>(() => availableFixtures().filter(isFixtureChecked));

	const toggleFixture = (fixturePath: string) => {
		// The choice is of all files, also of those not listed for a debug adapter: they stay as they are.
		const all = allFixtures();
		const target = canonical(fixturePath);
		// Keep fixtures ordered DDL-before-seed (`all` order) so dap-stdio always seeds after schema creation.
		const next = all.filter((f) => isFixtureChecked(f) !== (canonical(f) === target));
		// Preserve explicit empty `[]` when user unchecks all fixtures; normalize back to `null` only if all are re-checked.
		setSelectedFixtures(next.length === all.length ? null : next);
	};

	/**
	 * Which procedure is run is chosen from the language server's list, which comes a moment after the script. A run that
	 * was asked for before that used to be one of the whole script, and nothing said so.
	 */
	let waiting = false;
	const procedureKnown = async (): Promise<boolean> => {
		if (waiting) return false;
		const p = targetPath();
		if (!p || targetKind() !== "script") return true;
		const canonP = canonical(p);
		const chosen = () => {
			const cur = snapshot(debug);
			return cur.selectedProcedurePath === canonP && (cur.selectedProcedure !== "" || cur.selectedProcedureTopLevelPath === canonP);
		};
		waiting = true;
		try {
			for (const from = Date.now(); untrack(() => !symbolsReady() && serverComes()) && !chosen(); await new Promise((done) => setTimeout(done, 30))) {
				if (untrack(targetPath) !== p) return false;
				if (Date.now() - from > PROCEDURES_MS) {
					notify(`The language server has not listed the procedures of ${baseName(p)} yet, so the whole script is run.`);
					break;
				}
			}
			// The choice, and the parameters that go with it, follow from the list.
			flush();
			return untrack(targetPath) === p;
		} finally {
			waiting = false;
		}
	};
	createEffect(
		() => root(),
		() => registerProcedureKnown(procedureKnown),
	);

	const handleLaunch = async () => {
		if (isDebugLaunchPending() || !(await procedureKnown())) return;
		flushActiveDebugMarks();
		const p = targetPath();
		const kind = targetKind();
		if (!p || !kind) {
			notify("Open or pick an SSL script, Data Source (.ds), or SQL file first.");
			return;
		}
		const chosenBackend = backendKind();
		const plainParams = readLatestParams().map(stripParamRow);
		const key = targetParamKey();
		const cur = snapshot(debug);
		const proc = kind === "script" && cur.selectedProcedurePath === canonical(p) ? cur.selectedProcedure || undefined : undefined;
		const { stopOnEntry, rollback, traceMode, selectedFixtures } = cur;
		if (key) saveRecentParams(key, plainParams, true);

		// Pass resolved live fixtures directly when loaded (only for local-sql / dap-stdio; starlims-http ignores fixtures).
		const fixtures =
			chosenBackend !== "starlims-http" && selectedFixtures !== null && fixturesLoaded() ? [...activeFixtures()] : undefined;
		await launchDebug({
			path: p,
			targetKind: kind,
			backend: chosenBackend,
			procedure: proc,
			parameters: plainParams,
			fixtures,
			stopOnEntry,
			rollback,
			traceMode,
		});
	};

	const handleAddWatch = async () => {
		await promptAddWatch();
	};

	const handleClearBreakpoints = async () => {
		if (!debug.breakpoints.length) return;
		await confirmClearAllBreakpoints();
	};

	const active = () => isDebugActiveReactive();
	const phase = () => debug.session.phase;
	const isReplaying = () => phase() === "replaying";
	const isPausedOrReplaying = () => phase() === "paused" || phase() === "replaying";
	const canStepBack = () =>
		isReplaying() || (phase() === "paused" && debug.session.backend === "dap-stdio" && Boolean(debug.session.capabilities?.supportsStepBack));

	const relLabel = (p: string) => (state.workspace ? relativeInWorkspace(p) : baseName(p));
	const dirHint = (p: string) => debugDirHint(p, relLabel(p));

	const backendLabel = (b: DebugBackendKind) =>
		b === "starlims-http" ? "STARLIMS Dev Bridge" : b === "local-sql" ? "Local SQL Fixture" : "Offline DAP Adapter";

	return (
		<div class="panel-body debug-panel" data-panel="debug">
			<div class="panel-title">
				<span>Run and Debug</span>
				<div class="debug-title-actions">
					<button
						type="button"
						title="Test active backend connection"
						aria-label="Test debug backend connection"
						disabled={debug.checkingHealth}
						onClick={() => void testDebugHealth(backendKind())}
					>
						<Icon name="plug" />
					</button>
					<button
						type="button"
						title="Configure Debugger & STARLIMS Dev Bridge settings"
						aria-label="Open Debugger settings"
						onClick={() => openSettings("debug")}
					>
						<Icon name="gear" />
					</button>
				</div>
			</div>

			<Show when={active()}>
				<div class="debug-toolbar" data-keyboard-home=".debug-run-btn" role="toolbar" aria-label="Debug session controls">
					<Show when={isPausedOrReplaying()}>
						<button type="button" class="debug-tb-btn primary" title="Continue (F5)" aria-label="Continue" onClick={() => void continueDebug()}>
							<Icon name="debug-continue" />
						</button>
						<button type="button" class="debug-tb-btn" title="Step Over (F10)" aria-label="Step Over" onClick={() => void stepOverDebug()}>
							<Icon name="debug-step-over" />
						</button>
						<button type="button" class="debug-tb-btn" title="Step Into (F11)" aria-label="Step Into" onClick={() => void stepIntoDebug()}>
							<Icon name="debug-step-into" />
						</button>
						<button type="button" class="debug-tb-btn" title="Step Out (Shift+F11)" aria-label="Step Out" onClick={() => void stepOutDebug()}>
							<Icon name="debug-step-out" />
						</button>
						<Show when={canStepBack()}>
							<button
								type="button"
								class="debug-tb-btn"
								title={isReplaying() ? "Step Back in Trace Replay" : "Step Back"}
								aria-label="Step Back"
								disabled={isReplaying() && (debug.session.replayIndex ?? 0) <= 0}
								onClick={() => void stepBackDebug()}
							>
								<Icon name="debug-step-back" />
							</button>
						</Show>
					</Show>
					<Show when={phase() === "running" && debug.session.backend === "dap-stdio"}>
						<button type="button" class="debug-tb-btn" title="Pause" aria-label="Pause" onClick={() => void pauseDebug()}>
							<Icon name="debug-pause" />
						</button>
					</Show>
					<span class="spacer" />
					<button type="button" class="debug-tb-btn danger" title="Stop (Shift+F5)" aria-label="Stop" onClick={() => void stopDebug()}>
						<Icon name="debug-stop" />
					</button>
				</div>
				<Show when={isReplaying() && (debug.session.replayCount ?? 0) > 1}>
					<div class="debug-replay-bar">
						<span class="debug-replay-label">
							Trace step {(debug.session.replayIndex ?? 0) + 1} / {debug.session.replayCount}
						</span>
						<input
							type="range"
							min="0"
							max={Math.max(0, (debug.session.replayCount ?? 1) - 1)}
							value={debug.session.replayIndex ?? 0}
							aria-label="Trace replay step"
							aria-valuetext={`Step ${(debug.session.replayIndex ?? 0) + 1} of ${debug.session.replayCount}`}
							onInput={(e) => void replayJumpDebug(Number(e.currentTarget.value))}
						/>
					</div>
				</Show>
			</Show>

			<div class="debug-body" tabindex={-1} data-autofocus="">
				{/* Launch configuration box */}
				<div class="debug-launch-card">
					<div class="debug-field-row">
						<label class="debug-field-label" for="debug-backend-select">Backend</label>
						<select
							id="debug-backend-select"
							class="debug-select"
							value={debug.backendChoice ?? ""}
							onChange={(e) => {
								const raw = e.currentTarget.value;
								setDebug((s) => {
									s.backendChoice = raw ? (raw as DebugBackendKind) : null;
								});
							}}
						>
							<option value="">Auto ({backendLabel(autoDebugBackend(targetPath()))})</option>
							<option value="starlims-http">STARLIMS Dev Bridge (Primary)</option>
							<option value="local-sql">Local SQL Fixture (Built-in)</option>
							<option value="dap-stdio">Offline DAP Adapter (Backup)</option>
						</select>
					</div>

					<div class="debug-field-row">
						<span class="debug-field-label">Target</span>
						<div class="debug-target-picker">
							<span class="debug-target-name" title={targetPath() ? relLabel(targetPath()!) : "No runnable file selected"}>
								<Show when={targetPath()} fallback="No script or .ds open">
									{(p) => (
										<>
											<span class="debug-target-file">{baseName(p())}</span>
											<Show when={dirHint(p())}>
												{(d) => <span class="debug-target-dir">{d()}</span>}
											</Show>
										</>
									)}
								</Show>
							</span>
							<Show when={debug.pinnedTarget}>
								<button
									type="button"
									class="debug-row-rm"
									title="Unpin target (follow active editor)"
									aria-label="Unpin debug target"
									onClick={() =>
										setDebug((s) => {
											s.pinnedTarget = null;
										})
									}
								>
									<Icon name="close" />
								</button>
							</Show>
							<button type="button" class="debug-mini-btn" title="Pick a workspace file to debug" onClick={() => void pickTargetFile()}>
								Pick…
							</button>
						</div>
					</div>

					{/* There for every script from the start: a row that came with the list pushed the run button away from under the mouse. */}
					<Show when={targetKind() === "script"}>
						<div class="debug-field-row">
							<label class="debug-field-label" for="debug-proc-select">Procedure</label>
							<select
								ref={procSelectEl}
								id="debug-proc-select"
								class="debug-select"
								value={debug.selectedProcedure}
								onChange={(e) => {
									const v = e.currentTarget.value;
									const curPath = targetPath();
									const canonP = curPath ? canonical(curPath) : null;
									setDebug((s) => {
										s.selectedProcedure = v;
										s.selectedProcedurePath = canonP;
										s.selectedProcedureTopLevelPath = v === "" ? canonP : null;
									});
								}}
							>
								<Show when={!readsProcedures() || unlistedProcedure()} fallback={<option value="">Reading the procedures…</option>}>
									<option value="">(Top-level script)</option>
								</Show>
								<Show when={unlistedProcedure()}>{(name) => <option value={name()}>{name()}</option>}</Show>
								<For each={procedures()} keyed={(pr) => `${pr.name}@${pr.line}`}>
									{(pr) => <option value={pr().name}>{pr().name} (L{pr().line})</option>}
								</For>
							</select>
						</div>
					</Show>

					<div class="debug-options-row">
						<label class="debug-check" title="Wrap database writes in a transaction and roll back after capturing results">
							<input
								type="checkbox"
								checked={debug.rollback}
								onChange={(e) => setDebug((s) => { s.rollback = e.currentTarget.checked; })}
							/>
							<span>Rollback writes</span>
						</label>
						<Show when={backendKind() === "starlims-http" && targetKind() === "script"}>
							<label class="debug-check" title="Capture step-by-step execution trace for interactive Trace Replay stepping">
								<input
									type="checkbox"
									checked={debug.traceMode}
									onChange={(e) => setDebug((s) => { s.traceMode = e.currentTarget.checked; })}
								/>
								<span>Trace replay</span>
							</label>
						</Show>
						<Show when={backendKind() === "dap-stdio"}>
							<label class="debug-check" title="Pause on the first executable statement">
								<input
									type="checkbox"
									checked={debug.stopOnEntry}
									onChange={(e) => setDebug((s) => { s.stopOnEntry = e.currentTarget.checked; })}
								/>
								<span>Stop on entry</span>
							</label>
						</Show>
					</div>

					<div class="debug-run-actions">
						<button
							type="button"
							class="debug-run-btn"
							disabled={!targetPath() || phase() === "launching" || isDebugLaunchPending()}
							onClick={() => void handleLaunch()}
						>
							<Icon name="play" />
							<span>
								{targetKind() === "datasource" || targetKind() === "sql"
									? `Run ${targetKind() === "datasource" ? "Data Source" : "SQL"}`
									: backendKind() === "dap-stdio"
										? "Start Debugging"
										: "Run & Trace"}
							</span>
						</button>
						<Show when={hasSessionAuthSecret()}>
							<button
								type="button"
								class="debug-mini-btn"
								title="Forget in-memory STARLIMS bridge session credentials"
								aria-label="Forget cached session credentials"
								onClick={() => {
									clearSessionAuthSecret();
									notify("Cleared in-memory STARLIMS bridge credentials.");
								}}
							>
								<Icon name="lock" />
							</button>
						</Show>
					</div>

					<Show when={debug.health}>
						{(h) => (
							<p class={["debug-status-banner", h().ok ? "ok" : "err"]} role="status">
								{backendLabel(h().backend)}: {h().message}
							</p>
						)}
					</Show>
					<Show when={debug.session.error}>
						<div class="debug-status-banner err debug-status-dismissible" role="alert">
							<span class="debug-status-text">{debug.session.error}</span>
							<button
								type="button"
								class="debug-row-rm"
								title="Dismiss debug error"
								aria-label="Dismiss debug error"
								onClick={dismissDebugError}
							>
								<Icon name="close" />
							</button>
						</div>
					</Show>
				</div>

				{/* Section: Parameters */}
				<section class="debug-section">
					<div class="debug-sec-head">
						<button type="button" class="debug-sec-toggle" aria-expanded={openSections().params ? "true" : "false"} onClick={() => toggleSec("params")}>
							<Icon name={openSections().params ? "chevron-down" : "chevron-right"} />
							<span>Parameters</span>
							<Show when={params().length > 0}>
								<span class="debug-sec-count">{params().length}</span>
							</Show>
						</button>
						<button type="button" class="debug-sec-act" title="Add parameter" aria-label="Add parameter" onClick={addParam}>
							<Icon name="add" />
						</button>
					</div>
					<Show when={openSections().params}>
						<div class="debug-sec-body">
							<Show when={params().length > 0} fallback={<p class="debug-empty">No parameters detected. Click + to add inputs.</p>}>
								<For each={params()} keyed={(p) => p.id}>
									{(param) => (
										<div class="debug-param-row">
											<input
												type="text"
												class="debug-param-name"
												aria-label="Parameter name"
												value={param().name}
												onInput={(e) => updateParamById(param().id, { name: e.currentTarget.value })}
											/>
											<select
												class="debug-param-type"
												aria-label={`Type for ${param().name}`}
												value={param().type}
												onChange={(e) => updateParamById(param().id, { type: e.currentTarget.value as DebugParamType })}
											>
												<For each={PARAM_TYPES}>{(t) => <option value={t}>{t}</option>}</For>
											</select>
											<Show
												when={param().type === "boolean"}
												fallback={
													<input
														type="text"
														class="debug-param-val"
														aria-label={`Value for ${param().name}`}
														disabled={param().type === "null"}
														placeholder={
															param().type === "null"
																? "NIL"
																: param().type === "date"
																	? "YYYY-MM-DD"
																	: param().type === "json"
																		? '{"key": 1}'
																		: "value"
														}
														value={param().type === "null" ? "" : param().value}
														onInput={(e) => updateParamById(param().id, { value: e.currentTarget.value })}
													/>
												}
											>
												<select
													class="debug-param-val"
													aria-label={`Boolean value for ${param().name}`}
													value={param().value.trim().toLowerCase() === "true" ? "true" : "false"}
													onChange={(e) => updateParamById(param().id, { value: e.currentTarget.value })}
												>
													<option value="true">true</option>
													<option value="false">false</option>
												</select>
											</Show>
											<button
												type="button"
												class="debug-row-rm"
												title={`Remove ${param().name}`}
												aria-label={`Remove ${param().name}`}
												onClick={() => removeParamById(param().id)}
											>
												<Icon name="close" />
											</button>
										</div>
									)}
								</For>
							</Show>
						</div>
					</Show>
				</section>

				{/* Section: SQL Fixtures (for Local SQL & Offline DAP) */}
				<Show when={backendKind() === "local-sql" || backendKind() === "dap-stdio"}>
					<section class="debug-section">
						<div class="debug-sec-head">
							<button type="button" class="debug-sec-toggle" aria-expanded={openSections().fixtures ? "true" : "false"} onClick={() => toggleSec("fixtures")}>
								<Icon name={openSections().fixtures ? "chevron-down" : "chevron-right"} />
								<span>SQL Fixtures</span>
								<span class="debug-sec-count">
									{activeFixtures().length}/{availableFixtures().length}
								</span>
							</button>
						</div>
						<Show when={openSections().fixtures}>
							<div class="debug-sec-body">
								<Show
									when={availableFixtures().length > 0}
									fallback={
										<p class="debug-empty">
											{backendKind() === "dap-stdio"
												? "Put .sql files with tables and rows into a folder named database in the schema folder: a debug adapter is given those."
												: "Put .sql files with tables and rows into the schema folder: a local run takes its tables from them."}
										</p>
									}
								>
									<For each={availableFixtures()}>
										{(f) => {
											const owner = () => folderForPath(f);
											// Two of one name in one folder are told apart by where they lie.
											const label = () =>
												availableFixtures().some((other) => other !== f && baseName(other) === baseName(f) && folderForPath(other)?.path === owner()?.path) ? relLabel(f)
												: isMultiRootWorkspace() && owner() ? `${owner()!.name}/${baseName(f)}`
												: baseName(f);
											return (
												<label class="debug-fixture-row">
													<input type="checkbox" checked={isFixtureChecked(f)} onChange={() => toggleFixture(f)} />
													<span title={relLabel(f)}>{label()}</span>
												</label>
											);
										}}
									</For>
								</Show>
							</div>
						</Show>
					</section>
				</Show>

				{/* Section: Variables */}
				<section class="debug-section">
					<div class="debug-sec-head">
						<button type="button" class="debug-sec-toggle" aria-expanded={openSections().variables ? "true" : "false"} onClick={() => toggleSec("variables")}>
							<Icon name={openSections().variables ? "chevron-down" : "chevron-right"} />
							<span>Variables</span>
						</button>
					</div>
					<Show when={openSections().variables}>
						<div class="debug-sec-body">
							<Show
								when={debug.scopes.length > 0}
								fallback={<p class="debug-empty">{isPausedOrReplaying() ? "No variables in this frame." : "Pause or run a Trace Replay to inspect variables."}</p>}
							>
								<div role="tree" aria-label="Debug variables">
									<For each={debug.scopes}>
										{(scope, sIdx) => {
											const scopeKey = () => `s${sIdx()}`;
											const canExpand = () => scope.variablesReference > 0;
											const loadedVars = () => debug.variables[scope.variablesReference];
											const isScopeOpen = () => canExpand() && Boolean(debug.expandedRefs[scope.variablesReference]);
											const isScopeFocused = () => activeVarKey() === scopeKey();
											const rootAncestors = () => new Set<number>(canExpand() ? [scope.variablesReference] : []);
											return (
												<div
													class="debug-scope-group"
													role="treeitem"
													aria-level={1}
													aria-expanded={canExpand() ? (isScopeOpen() ? "true" : "false") : undefined}
													tabindex={isScopeFocused() ? 0 : -1}
													onFocus={(e) => {
														if (e.target === e.currentTarget) setFocusedVarKey(scopeKey());
													}}
													onKeyDown={(e) => {
														if (e.target !== e.currentTarget) return;
														if (e.key === "ArrowDown") {
															e.preventDefault();
															moveTreeFocus(e.currentTarget, "down");
															return;
														}
														if (e.key === "ArrowUp") {
															e.preventDefault();
															moveTreeFocus(e.currentTarget, "up");
															return;
														}
														if (e.key === "Home") {
															e.preventDefault();
															moveTreeFocus(e.currentTarget, "home");
															return;
														}
														if (e.key === "End") {
															e.preventDefault();
															moveTreeFocus(e.currentTarget, "end");
															return;
														}
														if (e.key === "ArrowRight") {
															if (!canExpand()) return;
															e.preventDefault();
															if (!isScopeOpen()) {
																void toggleVariableExpand(scope.variablesReference);
															} else {
																e.currentTarget.querySelector<HTMLElement>(':scope > [role="group"] > [role="treeitem"]')?.focus();
															}
															return;
														}
														if (e.key === "ArrowLeft") {
															if (canExpand() && isScopeOpen()) {
																e.preventDefault();
																void toggleVariableExpand(scope.variablesReference);
															}
															return;
														}
														if (canExpand() && (e.key === "Enter" || e.key === " ")) {
															e.preventDefault();
															void toggleVariableExpand(scope.variablesReference);
														}
													}}
												>
													<div
														class={["debug-scope-toggle", { static: !canExpand() }]}
														onClick={(e) => {
															e.stopPropagation();
															setFocusedVarKey(scopeKey());
															if (canExpand()) void toggleVariableExpand(scope.variablesReference);
														}}
													>
														<Show when={canExpand()}>
															<Icon name={isScopeOpen() ? "chevron-down" : "chevron-right"} />
														</Show>
														<span>{scope.name}</span>
														<Show when={!canExpand()}>
															<span class="debug-scope-hint">empty</span>
														</Show>
														<Show when={canExpand() && scope.expensive && !isScopeOpen() && loadedVars() === undefined}>
															<span class="debug-scope-hint">click to load</span>
														</Show>
													</div>
													<Show when={isScopeOpen()}>
														<Show
															when={loadedVars() !== undefined}
															fallback={<p class="debug-empty compact">Loading…</p>}
														>
															<Show when={loadedVars()!.length > 0} fallback={<p class="debug-empty compact">Empty</p>}>
																<div role="group">
																	<VariableTreeNodes
																		list={loadedVars()!}
																		depth={0}
																		prefix={scopeKey()}
																		ancestors={rootAncestors()}
																		activeKey={activeVarKey}
																		onFocusKey={setFocusedVarKey}
																	/>
																</div>
															</Show>
														</Show>
													</Show>
												</div>
											);
										}}
									</For>
								</div>
							</Show>
						</div>
					</Show>
				</section>

				{/* Section: Watch */}
				<section class="debug-section">
					<div class="debug-sec-head">
						<button type="button" class="debug-sec-toggle" aria-expanded={openSections().watch ? "true" : "false"} onClick={() => toggleSec("watch")}>
							<Icon name={openSections().watch ? "chevron-down" : "chevron-right"} />
							<span>Watch</span>
							<Show when={debug.watches.length > 0}>
								<span class="debug-sec-count">{debug.watches.length}</span>
							</Show>
						</button>
						<button type="button" class="debug-sec-act" title="Add watch expression" aria-label="Add watch expression" onClick={() => void handleAddWatch()}>
							<Icon name="add" />
						</button>
					</div>
					<Show when={openSections().watch}>
						<div class="debug-sec-body">
							<Show when={debug.watches.length > 0} fallback={<p class="debug-empty">No watch expressions. Click + to watch a variable.</p>}>
								<For each={debug.watches}>
									{(expr) => {
										const res = () => debug.watchResults[expr];
										return (
											<div class="debug-watch-row">
												<span class="debug-var-name" title={expr}>{expr}</span>
												<span class="debug-var-sep">:</span>
												<span class={["debug-var-val", { err: res()?.error }]} title={res()?.value ?? "not evaluated"}>
													{res()?.value ?? "—"}
												</span>
												<button type="button" class="debug-row-rm" title={`Remove watch ${expr}`} aria-label={`Remove watch ${expr}`} onClick={() => removeWatch(expr)}>
													<Icon name="close" />
												</button>
											</div>
										);
									}}
								</For>
							</Show>
						</div>
					</Show>
				</section>

				{/* Section: Call Stack */}
				<section class="debug-section">
					<div class="debug-sec-head">
						<button type="button" class="debug-sec-toggle" aria-expanded={openSections().stack ? "true" : "false"} onClick={() => toggleSec("stack")}>
							<Icon name={openSections().stack ? "chevron-down" : "chevron-right"} />
							<span>Call Stack</span>
							<Show when={debug.session.frames.length > 0}>
								<span class="debug-sec-count">{debug.session.frames.length}</span>
							</Show>
						</button>
					</div>
					<Show when={openSections().stack}>
						<div class="debug-sec-body">
							<Show when={debug.session.frames.length > 0} fallback={<p class="debug-empty">Not paused.</p>}>
								<For each={debug.session.frames}>
									{(fr) => {
										const isSelected = () => (debug.activeFrameId ?? debug.session.frames[0]?.id) === fr.id;
										return (
											<button
												type="button"
												class={["debug-stack-row", { active: isSelected() }]}
												aria-current={isSelected() ? "true" : undefined}
												title={fr.path ? `${relLabel(fr.path)}:${fr.line}` : `external:${fr.line}`}
												onClick={() => void selectDebugFrame(fr.id)}
											>
												<span class="debug-stack-name">{fr.name}</span>
												<span class="debug-stack-loc">
													{fr.path ? relLabel(fr.path) : "external"}:{fr.line}
												</span>
											</button>
										);
									}}
								</For>
							</Show>
						</div>
					</Show>
				</section>

				{/* Section: Breakpoints */}
				<section class="debug-section">
					<div class="debug-sec-head">
						<button type="button" class="debug-sec-toggle" aria-expanded={openSections().breakpoints ? "true" : "false"} onClick={() => toggleSec("breakpoints")}>
							<Icon name={openSections().breakpoints ? "chevron-down" : "chevron-right"} />
							<span>Breakpoints</span>
							<Show when={debug.breakpoints.length > 0}>
								<span class="debug-sec-count">{debug.breakpoints.length}</span>
							</Show>
						</button>
						<Show when={debug.breakpoints.length > 0}>
							<button type="button" class="debug-sec-act" title="Remove all breakpoints" aria-label="Remove all breakpoints" onClick={() => void handleClearBreakpoints()}>
								<Icon name="clear-all" />
							</button>
						</Show>
					</div>
					<Show when={openSections().breakpoints}>
						<div class="debug-sec-body">
							<Show
								when={debug.breakpoints.length > 0}
								fallback={<p class="debug-empty">Click the editor gutter (or press Ctrl+F9) to set a breakpoint.</p>}
							>
								<For each={debug.breakpoints} keyed={(bp) => bp.id}>
									{(bp) => (
										<div class="debug-bp-row">
											<input
												type="checkbox"
												aria-label={`Enable breakpoint at ${relLabel(bp().path)} line ${bp().line}`}
												checked={bp().enabled}
												onChange={(e) => void setBreakpointEnabled(bp(), e.currentTarget.checked)}
											/>
											<button
												type="button"
												class="debug-bp-jump"
												title={
													bp().condition
														? `${relLabel(bp().path)}:${bp().line} — Condition: ${bp().condition}`
														: bp().logMessage
															? `${relLabel(bp().path)}:${bp().line} — Logpoint: ${bp().logMessage}`
															: `${relLabel(bp().path)}:${bp().line}`
												}
												onClick={() => void openFile(bp().path, { reveal: { line: bp().line, column: 1 } })}
											>
												<span class="debug-bp-file">{baseName(bp().path)}</span>
												<Show when={dirHint(bp().path)}>
													{(d) => <span class="debug-bp-dir">{d()}</span>}
												</Show>
												<span class="debug-bp-line">:{bp().line}</span>
												<Show when={bp().condition}>
													<span class="debug-bp-tag" title={bp().condition}>if</span>
												</Show>
												<Show when={bp().logMessage}>
													<span class="debug-bp-tag" title={bp().logMessage}>log</span>
												</Show>
											</button>
											<button
												type="button"
												class="debug-row-rm"
												title={`Remove breakpoint at ${relLabel(bp().path)} line ${bp().line}`}
												aria-label={`Remove breakpoint at ${relLabel(bp().path)} line ${bp().line}`}
												onClick={() => void removeBreakpoint(bp())}
											>
												<Icon name="close" />
											</button>
										</div>
									)}
								</For>
							</Show>
						</div>
					</Show>
				</section>
			</div>
		</div>
	);
}
