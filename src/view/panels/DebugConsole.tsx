// Bottom Debug panel (ADR 0055): Console REPL, Data Source Result Grid,
// SQL Query Trace, and Fixture Database Before/After Row Diff.
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { formatDebugCell, formatDebugValue, type DebugDataSourceResult, type DebugDbDiff } from "../../shared/debugProtocol";
import { listSaid } from "../../shared/gitStatus";
import { baseName } from "../../shared/paths";
import { copyText } from "../commands";
import { clearDebugConsole, debug, evaluateRepl, setDebug, type DebugConsoleTab } from "../debug/store";
import { Icon } from "../Icon";
import { folderForPath, isMultiRootWorkspace, notify, openFile, relativeInWorkspace, state } from "../state";

/** Formats a Debug Console source jump label with `<folder>/<basename>` disambiguation in multi-root workspaces (C2-D11). */
export function debugConsoleSourceLabel(path: string): string {
	const owner = isMultiRootWorkspace() ? folderForPath(path) : null;
	return owner ? `${owner.name}/${baseName(path)}` : baseName(path);
}

export const GRID_PAGE_SIZE = 200;
const CONSOLE_TABS: readonly DebugConsoleTab[] = ["console", "result", "sql", "diff"];

export function resultToCsv(res: DebugDataSourceResult): string {
	const esc = (v: unknown) => {
		const s = formatDebugCell(v, 10_000);
		return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
	};
	const lines = [res.columns.map(esc).join(",")];
	for (const row of res.rows) lines.push(row.map(esc).join(","));
	return `${lines.join("\n")}\n`;
}

export function uniqueColumnKeys(columns: readonly string[]): string[] {
	const used = new Set<string>();
	return columns.map((col, idx) => {
		const base = col || `col_${idx + 1}`;
		let candidate = base;
		let n = 2;
		while (used.has(candidate)) {
			candidate = `${base}_${n++}`;
		}
		used.add(candidate);
		return candidate;
	});
}

export function resultToJson(res: DebugDataSourceResult): string {
	const keys = uniqueColumnKeys(res.columns);
	const objs = res.rows.map((row) => Object.fromEntries(keys.map((k, i) => [k, row[i] ?? null])));
	return JSON.stringify(objs, null, 2) + "\n";
}

export function nextConsoleTabForKey(current: DebugConsoleTab, key: string): DebugConsoleTab | null {
	const idx = CONSOLE_TABS.indexOf(current);
	if (idx < 0) return null;
	if (key === "ArrowRight") return CONSOLE_TABS[(idx + 1) % CONSOLE_TABS.length]!;
	if (key === "ArrowLeft") return CONSOLE_TABS[(idx - 1 + CONSOLE_TABS.length) % CONSOLE_TABS.length]!;
	if (key === "Home") return CONSOLE_TABS[0]!;
	if (key === "End") return CONSOLE_TABS[CONSOLE_TABS.length - 1]!;
	return null;
}

export function nextResultGridCell(
	row: number,
	col: number,
	rowCount: number,
	colCount: number,
	key: string,
): [number, number] | null {
	const maxR = Math.max(0, rowCount - 1);
	const maxC = Math.max(0, colCount - 1);
	const clamp = (r: number, c: number): [number, number] => [
		Math.max(0, Math.min(maxR, r)),
		Math.max(0, Math.min(maxC, c)),
	];
	if (key === "ArrowRight") return clamp(row, col + 1);
	if (key === "ArrowLeft") return clamp(row, col - 1);
	if (key === "ArrowDown") return clamp(row + 1, col);
	if (key === "ArrowUp") return clamp(row - 1, col);
	if (key === "Home") return clamp(row, 0);
	if (key === "End") return clamp(row, maxC);
	return null;
}

/**
 * What stands in the grid where there are no rows. That a run changed none is said only where that is known: DB Diff
 * looks at the first rows of a table, a bridge need not send one, and what a statement did is in the trace.
 */
export function gridSays(): string {
	if (debug.session.phase === "failed") return "The run failed. The console says why.";
	if (!debug.result) return "No Data Source rows yet. Run a SQL or SSL Data Source (.ds) to inspect results here.";
	if (debug.dbDiff?.changed) return "The run gave no rows. What it changed is under DB Diff.";
	if (debug.sqlEvents.some((each) => each.rowCount !== 0)) return "The run gave no rows. What each statement did is under SQL Trace.";
	return debug.dbDiff ? "The run gave no rows and changed none." : "The run gave no rows.";
}

/** What stands under DB Diff beside the rows that differ: that there are none, and which tables are not looked at whole. */
export const diffSays = (diff: DebugDbDiff): string =>
	[
		diff.changed && diff.tables.length ? "" : diff.partly ? "No row that was compared differs." : "No database rows were inserted, updated, or deleted.",
		diff.partly ? `Only the first ${diff.partly.rows.toLocaleString("en-US")} rows of ${listSaid(diff.partly.tables)} are compared. What each statement did is under SQL Trace.` : "",
	]
		.filter(Boolean)
		.join(" ");

export function DebugConsoleHeaderActions() {
	return null;
}

export function DebugConsole() {
	const [replInput, setReplInput] = createSignal("");
	const [history, setHistory] = createSignal<string[]>([]);
	const [histIdx, setHistIdx] = createSignal(-1);
	const [gridPage, setGridPage] = createSignal(0);
	const [focusedCell, setFocusedCell] = createSignal<[number, number]>([0, 0]);
	let logEl: HTMLDivElement | undefined;

	const tab = () => debug.consoleTab;
	const setTab = (next: DebugConsoleTab) =>
		setDebug((s) => {
			s.consoleTab = next;
		});

	// Reset grid pagination & roving cell focus whenever a new result arrives.
	createEffect(
		() => debug.result,
		() => {
			setGridPage(0);
			setFocusedCell([0, 0]);
		},
	);

	// Reset roving cell focus to top-left when paging through Result Grid.
	createEffect(
		() => gridPage(),
		() => {
			setFocusedCell([0, 0]);
		},
	);

	// Auto-scroll Console log to the newest entry whenever new entries arrive (tracks monotonic id so trimming at 500 never stalls scrolling).
	createEffect(
		() => [debug.consoleTab, debug.consoleEntries.at(-1)?.id ?? 0] as const,
		([curTab, lastId]) => {
			if (curTab !== "console" || lastId === 0 || !logEl) return;
			queueMicrotask(() => {
				if (logEl) logEl.scrollTop = logEl.scrollHeight;
			});
		},
	);

	const copyResultCsv = () => {
		const res = debug.result;
		if (!res || !res.columns.length) return;
		void copyText(resultToCsv(res), "Copied Result Grid as CSV.");
	};

	const copyResultJson = () => {
		const res = debug.result;
		if (!res) return;
		void copyText(resultToJson(res), "Copied Result Grid as JSON.");
	};

	const onSubtabKeyDown = (e: KeyboardEvent & { currentTarget: HTMLElement }, current: DebugConsoleTab) => {
		const target = nextConsoleTabForKey(current, e.key);
		if (!target) return;
		e.preventDefault();
		setTab(target);
		const btn = e.currentTarget.closest('[role="tablist"]')?.querySelector<HTMLElement>(`#debug-subtab-${target}`);
		btn?.focus();
	};

	const submitRepl = async () => {
		const raw = replInput().trim();
		if (!raw) return;
		setHistory((h) => [raw, ...h.slice(0, 49)]);
		setHistIdx(-1);
		setReplInput("");
		await evaluateRepl(raw);
	};

	const onReplKeyDown = (e: KeyboardEvent) => {
		if (e.isComposing || e.keyCode === 229) return;
		if (e.key === "Enter") {
			e.preventDefault();
			void submitRepl();
			return;
		}
		if (e.key === "ArrowUp") {
			const h = history();
			if (!h.length) return;
			e.preventDefault();
			const next = Math.min(h.length - 1, histIdx() + 1);
			setHistIdx(next);
			setReplInput(h[next] ?? "");
		} else if (e.key === "ArrowDown") {
			if (histIdx() < 0) return;
			e.preventDefault();
			if (histIdx() === 0) {
				setHistIdx(-1);
				setReplInput("");
				return;
			}
			const next = histIdx() - 1;
			setHistIdx(next);
			setReplInput(history()[next] ?? "");
		}
	};

	const totalPages = createMemo(() => {
		const rows = debug.result?.rows.length ?? 0;
		return Math.max(1, Math.ceil(rows / GRID_PAGE_SIZE));
	});

	const visiblePageRows = createMemo(() => {
		const res = debug.result;
		if (!res) return [] as { row: unknown[]; absIndex: number }[];
		const start = gridPage() * GRID_PAGE_SIZE;
		return res.rows.slice(start, start + GRID_PAGE_SIZE).map((row, idx) => ({ row, absIndex: start + idx }));
	});

	const sourceLinkLabel = (p: string) => debugConsoleSourceLabel(p);
	const sourceLinkTitle = (p: string, line: number) =>
		`${state.workspace ? relativeInWorkspace(p) : p}:${line}`;

	return (
		<div class="debug-console-root">
			<div class="debug-subtabs-bar">
				<div class="debug-subtabs" role="tablist" aria-label="Debug console views">
					<button
						id="debug-subtab-console"
						type="button"
						role="tab"
						class={["debug-subtab", { active: tab() === "console" }]}
						aria-selected={tab() === "console" ? "true" : "false"}
						aria-controls="debug-tabpanel-console"
						tabindex={tab() === "console" ? 0 : -1}
						onClick={() => setTab("console")}
						onKeyDown={(e) => onSubtabKeyDown(e, "console")}
					>
						Console
					</button>
					<button
						id="debug-subtab-result"
						type="button"
						role="tab"
						class={["debug-subtab", { active: tab() === "result" }]}
						aria-selected={tab() === "result" ? "true" : "false"}
						aria-controls="debug-tabpanel-result"
						tabindex={tab() === "result" ? 0 : -1}
						onClick={() => setTab("result")}
						onKeyDown={(e) => onSubtabKeyDown(e, "result")}
					>
						Result Grid
						<Show when={debug.result && debug.result.rowCount > 0}>
							<span class="debug-subtab-count">{debug.result!.rowCount}</span>
						</Show>
					</button>
					<button
						id="debug-subtab-sql"
						type="button"
						role="tab"
						class={["debug-subtab", { active: tab() === "sql" }]}
						aria-selected={tab() === "sql" ? "true" : "false"}
						aria-controls="debug-tabpanel-sql"
						tabindex={tab() === "sql" ? 0 : -1}
						onClick={() => setTab("sql")}
						onKeyDown={(e) => onSubtabKeyDown(e, "sql")}
					>
						SQL Trace
						<Show when={debug.sqlEvents.length > 0}>
							<span class="debug-subtab-count">{debug.sqlEvents.length}</span>
						</Show>
					</button>
					<button
						id="debug-subtab-diff"
						type="button"
						role="tab"
						class={["debug-subtab", { active: tab() === "diff" }]}
						aria-selected={tab() === "diff" ? "true" : "false"}
						aria-controls="debug-tabpanel-diff"
						tabindex={tab() === "diff" ? 0 : -1}
						onClick={() => setTab("diff")}
						onKeyDown={(e) => onSubtabKeyDown(e, "diff")}
					>
						DB Diff
						<Show when={debug.dbDiff?.changed}>
							<span class="debug-subtab-count warn">{debug.dbDiff!.tables.length}</span>
						</Show>
					</button>
				</div>
				<div class="debug-console-acts" role="group" aria-label="Debug console actions">
					<Show when={tab() === "result" && debug.result && debug.result.columns.length > 0}>
						<button type="button" class="debug-sub-act" title="Copy Result Grid as CSV" aria-label="Copy Result Grid as CSV" onClick={copyResultCsv}>
							<Icon name="copy" />
						</button>
						<button type="button" class="debug-sub-act" title="Copy Result Grid as JSON" aria-label="Copy Result Grid as JSON" onClick={copyResultJson}>
							<Icon name="json" />
						</button>
					</Show>
					<Show when={tab() === "console" && debug.consoleEntries.length > 0}>
						<button type="button" class="debug-sub-act" title="Clear Debug Console" aria-label="Clear Debug Console" onClick={clearDebugConsole}>
							<Icon name="clear-all" />
						</button>
					</Show>
				</div>
			</div>
			<Switch>
				<Match when={debug.consoleTab === "console"}>
					<div id="debug-tabpanel-console" role="tabpanel" aria-labelledby="debug-subtab-console" class="debug-tabpanel">
						<div ref={logEl} class="debug-console-log" role="log" aria-label="Debug console output">
							<Show
								when={debug.consoleEntries.length > 0}
								fallback={<p class="debug-console-empty">Run a script or Data Source to see output, or evaluate expressions below while paused.</p>}
							>
								<For each={debug.consoleEntries}>
									{(entry) => (
										<div class={`debug-log-line ${entry.category}`}>
											<span class="debug-log-text">{entry.text}</span>
											<Show when={entry.path && entry.line}>
												<button
													type="button"
													class="debug-log-link"
													title={sourceLinkTitle(entry.path!, entry.line!)}
													onClick={() => void openFile(entry.path!, { reveal: { line: entry.line!, column: 1 } })}
												>
													{sourceLinkLabel(entry.path!)}:{entry.line}
												</button>
											</Show>
										</div>
									)}
								</For>
							</Show>
						</div>
						<div class="debug-repl-bar">
							<span class="debug-repl-prompt" aria-hidden="true">&gt;</span>
							<input
								type="text"
								class="debug-repl-input"
								autocomplete="off"
								spellcheck="false"
								aria-label="Debug Console expression"
								placeholder="Evaluate expression in active frame (Enter to run)…"
								value={replInput()}
								onInput={(e) => {
									setHistIdx(-1);
									setReplInput(e.currentTarget.value);
								}}
								onKeyDown={onReplKeyDown}
							/>
						</div>
					</div>
				</Match>

				<Match when={debug.consoleTab === "result"}>
					<div id="debug-tabpanel-result" role="tabpanel" aria-labelledby="debug-subtab-result" class="debug-grid-wrap">
						<Show
							when={debug.result && debug.result.columns.length > 0}
							fallback={
								<Show
									when={debug.session.returnValue !== undefined}
									fallback={<p class="debug-console-empty">{gridSays()}</p>}
								>
									<div class="debug-scalar-return">
										<strong>Return value:</strong>
										<code>{formatDebugValue(debug.session.returnValue, 1000)}</code>
									</div>
								</Show>
							}
						>
							{(_) => {
								const res = () => debug.result!;
								return (
									<>
										<div class="debug-grid-meta">
											<span>
												<Show
													when={res().truncated}
													fallback={
														<>
															{res().rowCount} {res().rowCount === 1 ? "row" : "rows"}
														</>
													}
												>
													{res().rowCount > res().rows.length
														? `Showing first ${res().rows.length} of ${res().rowCount} rows`
														: `${res().rows.length}+ rows (truncated)`}
												</Show>
												{" · "}
												{res().columns.length} {res().columns.length === 1 ? "column" : "columns"}
												<Show when={res().elapsedMs !== undefined}>{` · ${res().elapsedMs} ms`}</Show>
												<Show when={res().nullAsBlank}> · :NULLASBLANK</Show>
											</span>
											<Show when={totalPages() > 1}>
												<div class="debug-grid-pager">
													<button
														type="button"
														class="debug-mini-btn"
														data-steps=""
														disabled={gridPage() <= 0}
														aria-label="Previous result page"
														onClick={() => setGridPage((p) => Math.max(0, p - 1))}
													>
														Prev
													</button>
													<span>
														Page {gridPage() + 1} / {totalPages()}
													</span>
													<button
														type="button"
														class="debug-mini-btn"
														data-steps=""
														disabled={gridPage() >= totalPages() - 1}
														aria-label="Next result page"
														onClick={() => setGridPage((p) => Math.min(totalPages() - 1, p + 1))}
													>
														Next
													</button>
												</div>
											</Show>
										</div>
										<div class="debug-grid-scroll">
											<table class="debug-grid-table">
												<thead>
													<tr>
														<th class="debug-grid-rn">#</th>
														<For each={res().columns}>{(col) => <th>{col}</th>}</For>
													</tr>
												</thead>
												<tbody>
													<For each={visiblePageRows()}>
														{({ row, absIndex }, rIdx) => (
															<tr>
																<td class="debug-grid-rn">{absIndex + 1}</td>
																<For each={res().columns}>
																	{(_, cIdx) => {
																		const val = () => row[cIdx()];
																		const isNull = () => Boolean(res().nullCells?.[absIndex]?.[cIdx()]) || val() === null || val() === undefined;
																		const isFocused = () => focusedCell()[0] === rIdx() && focusedCell()[1] === cIdx();
																		const copyCell = () => {
																			if (isNull()) {
																				notify("Cell value is NULL.");
																				return;
																			}
																			void copyText(formatDebugCell(val(), 10_000), "Copied cell value.");
																		};
																		const moveGridFocus = (tbody: HTMLTableSectionElement | null, nr: number, nc: number) => {
																			const maxR = Math.max(0, visiblePageRows().length - 1);
																			const maxC = Math.max(0, res().columns.length - 1);
																			const cr = Math.max(0, Math.min(maxR, nr));
																			const cc = Math.max(0, Math.min(maxC, nc));
																			setFocusedCell([cr, cc]);
																			tbody?.querySelector<HTMLElement>(`td[data-grid-cell="${cr}:${cc}"]`)?.focus();
																		};
																		return (
																			<td
																				data-grid-cell={`${rIdx()}:${cIdx()}`}
																				class={{ "is-null": isNull() }}
																				tabindex={isFocused() ? 0 : -1}
																				onFocus={() => setFocusedCell([rIdx(), cIdx()])}
																				onClick={() => {
																					setFocusedCell([rIdx(), cIdx()]);
																					copyCell();
																				}}
																				onKeyDown={(e) => {
																					if (e.key === "Enter" || e.key === " ") {
																						e.preventDefault();
																						copyCell();
																						return;
																					}
																					const nextPos = nextResultGridCell(rIdx(), cIdx(), visiblePageRows().length, res().columns.length, e.key);
																					if (nextPos) {
																						e.preventDefault();
																						const tbody = e.currentTarget.closest("tbody");
																						moveGridFocus(tbody, nextPos[0], nextPos[1]);
																					}
																				}}
																				title="Click or press Enter to copy cell value (Arrow keys navigate)"
																			>
																				<Show when={!isNull()} fallback={<span class="debug-null-badge">{res().nullAsBlank ? '"" (NULL)' : "NULL"}</span>}>
																					{formatDebugCell(val())}
																				</Show>
																			</td>
																		);
																	}}
																</For>
															</tr>
														)}
													</For>
												</tbody>
											</table>
										</div>
									</>
								);
							}}
						</Show>
					</div>
				</Match>

				<Match when={debug.consoleTab === "sql"}>
					<div id="debug-tabpanel-sql" role="tabpanel" aria-labelledby="debug-subtab-sql" class="debug-sql-list">
						<Show when={debug.sqlEvents.length > 0} fallback={<p class="debug-console-empty">No SQL statements captured in this run.</p>}>
							<For each={debug.sqlEvents}>
								{(ev) => (
									<div class={["debug-sql-card", { err: Boolean(ev.error) }]}>
										<div class="debug-sql-meta">
											<span class="debug-sql-id">#{ev.id}</span>
											<Show when={ev.elapsedMs !== undefined}>
												<span>{ev.elapsedMs} ms</span>
											</Show>
											<Show when={ev.rowCount !== undefined}>
												<span>{ev.rowCount} {ev.rowCount === 1 ? "row" : "rows"}</span>
											</Show>
											<Show when={ev.error}>
												<span class="debug-sql-err">{ev.error}</span>
											</Show>
										</div>
										<pre class="debug-sql-code">{ev.sql}</pre>
										<Show when={ev.params}>
											<div class="debug-sql-params">
												<span>Params:</span>
												<code>{formatDebugValue(ev.params, 400)}</code>
											</div>
										</Show>
									</div>
								)}
							</For>
						</Show>
					</div>
				</Match>

				<Match when={debug.consoleTab === "diff"}>
					<div id="debug-tabpanel-diff" role="tabpanel" aria-labelledby="debug-subtab-diff" class="debug-diff-list">
						<Show
							when={debug.dbDiff}
							fallback={<p class="debug-console-empty">Run a Data Source or SQL script against local fixtures to inspect database mutations.</p>}
						>
							{(diff) => (
								<>
									<Show when={diffSays(diff())}>{(words) => <p class="debug-console-empty">{words()}</p>}</Show>
									<For each={diff().tables}>
										{(tbl) => {
											const insTotal = () => tbl.insertedTotal ?? tbl.inserted.length;
											const delTotal = () => tbl.deletedTotal ?? tbl.deleted.length;
											const capped = () => insTotal() > tbl.inserted.length || delTotal() > tbl.deleted.length;
											return (
												<div class="debug-diff-card">
													<div class="debug-diff-head">
														<strong>{tbl.table}</strong>
														<span>
															{tbl.beforeCount} → {tbl.afterCount} rows (+{insTotal()} / -{delTotal()}
															{capped() ? `, showing first ${Math.max(tbl.inserted.length, tbl.deleted.length)}` : ""})
														</span>
													</div>
													<div class="debug-grid-scroll">
														<table class="debug-grid-table">
															<thead>
																<tr>
																	<th class="debug-grid-rn">Δ</th>
																	<For each={tbl.columns}>{(col) => <th>{col}</th>}</For>
																</tr>
															</thead>
															<tbody>
																<For each={tbl.deleted}>
																	{(row) => (
																		<tr class="debug-diff-del">
																			<td class="debug-grid-rn">-</td>
																			<For each={row}>{(cell) => <td>{cell === null || cell === undefined ? "NULL" : formatDebugCell(cell)}</td>}</For>
																		</tr>
																	)}
																</For>
																<For each={tbl.inserted}>
																	{(row) => (
																		<tr class="debug-diff-ins">
																			<td class="debug-grid-rn">+</td>
																			<For each={row}>{(cell) => <td>{cell === null || cell === undefined ? "NULL" : formatDebugCell(cell)}</td>}</For>
																		</tr>
																	)}
																</For>
															</tbody>
														</table>
													</div>
												</div>
											);
										}}
									</For>
								</>
							)}
						</Show>
					</div>
				</Match>
			</Switch>
		</div>
	);
}
