// Isolated short-lived subprocess entry point for local SQL Data Source execution (ADR 0055).
// Reads LocalSqlRunOptions JSON from stdin and writes JSON result to stdout so timeouts & Stop
// can SIGKILL even a native sqlite3_step() infinite recursive CTE with zero leaked threads.
import { LocalSqlExecutionError, runLocalSqlDataSource, type LocalSqlRunOptions } from "./localSqlRunner";

export async function runLocalSqlWorkerFromStdin(): Promise<void> {
	let payload: string;
	try {
		const raw = await new Response(Bun.stdin.stream()).text();
		const options = JSON.parse(raw) as LocalSqlRunOptions;
		const output = runLocalSqlDataSource(options);
		payload = JSON.stringify({ ok: true, output });
	} catch (err: any) {
		if (err instanceof LocalSqlExecutionError) {
			payload = JSON.stringify({
				ok: false,
				message: err.message,
				sqlEvents: err.sqlEvents,
				elapsedMs: err.elapsedMs,
				note: err.note,
			});
		} else {
			payload = JSON.stringify({ ok: false, message: String(err?.message ?? err) });
		}
	}
	// Await full stdout pipe drain before callers (e.g., packaged `index.js --local-sql-worker`) invoke `process.exit(0)`.
	try {
		await Bun.write(Bun.stdout, payload);
	} catch (e: any) {
		if (e?.code !== "EPIPE") throw e;
	}
}

if (import.meta.main) {
	void runLocalSqlWorkerFromStdin();
}
