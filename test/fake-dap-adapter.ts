// Public fake DAP adapter over stdio for automated SSL Studio debugger tests (ADR 0055).
// Strictly clean-room synthetic test double — simulates SSL stepping, variables, watches,
// SQL events, Data Source results, and DB diffs using standard DAP Content-Length framing.
import { writeFileSync } from "node:fs";
import { createFrameReader, frame } from "../src/bun/frames";

const exitCodeArg = process.argv.find((a) => a.startsWith("--exit-code="));
const configuredExitCode = exitCodeArg ? Number.parseInt(exitCodeArg.slice("--exit-code=".length), 10) || 0 : 0;
const pidFileArg = process.argv.find((a) => a.startsWith("--pid-file="));
if (pidFileArg) writeFileSync(pidFileArg.slice("--pid-file=".length), String(process.pid), "utf8");

let outSeq = 1;
const send = (msg: Record<string, unknown>) => {
	process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...msg })));
};

const respond = (req: any, body: Record<string, unknown> = {}, success = true, message?: string) => {
	send({
		type: "response",
		request_seq: req.seq,
		command: req.command,
		success,
		...(message ? { message } : {}),
		body,
	});
};

const emitEvent = (event: string, body: Record<string, unknown> = {}) => {
	send({ type: "event", event, body });
};

let programPath = "";
let procedureName = "Main";
let stopOnEntry = false;
const breakpoints = new Map<string, number[]>();
let stepCursor = 0;

type StepSnap = {
	line: number;
	frameName: string;
	locals: Record<string, unknown>;
};

let steps: StepSnap[] = [];

function buildSteps(params: { name: string; value: unknown }[]): StepSnap[] {
	const sampleId = params.find((p) => p.name.toLowerCase() === "ssampleid")?.value ?? "S-1001";
	return [
		{ line: 5, frameName: procedureName, locals: { sSampleId: sampleId, nDays: 0, aRows: [] } },
		{ line: 8, frameName: procedureName, locals: { sSampleId: sampleId, nDays: 3, aRows: [["BAL-01", "2026-11-18"]] } },
		{ line: 12, frameName: `${procedureName} -> Helper`, locals: { sSampleId: sampleId, nDays: 4, oRule: { mode: "ROUTINE", active: true } } },
	];
}

function sendStop(reason: string) {
	emitEvent("stopped", { reason, threadId: 1, allThreadsStopped: true });
}

function finishRun() {
	emitEvent("output", { category: "stdout", output: `Finished ${procedureName}\n` });
	emitEvent("ssl/sqlEvent", {
		sql: "SELECT SAMPLE_ID, DUE_ON FROM DEMO_SAMPLES WHERE SAMPLE_ID = ?sSampleId?",
		params: { sSampleId: steps[0]?.locals.sSampleId ?? "S-1001" },
		elapsedMs: 4,
		rowCount: 1,
	});
	emitEvent("ssl/dataSourceResult", {
		columns: ["SAMPLE_ID", "DUE_ON"],
		rows: [[steps[0]?.locals.sSampleId ?? "S-1001", "2026-11-20"]],
		rowCount: 1,
		elapsedMs: 4,
	});
	emitEvent("ssl/dbDiff", {
		changed: false,
		tables: [],
	});
	emitEvent("terminated", {});
	emitEvent("exited", { exitCode: configuredExitCode });
}

function handleMessage(raw: string) {
	let req: any;
	try {
		req = JSON.parse(raw);
	} catch {
		return;
	}
	if (req?.type !== "request") return;

	switch (req.command) {
		case "initialize":
			respond(req, {
				supportsConfigurationDoneRequest: true,
				supportsConditionalBreakpoints: true,
				supportsEvaluateForHovers: true,
				supportsStepBack: true,
			});
			emitEvent("initialized", {});
			break;

		case "launch": {
			const args = req.arguments ?? {};
			programPath = String(args.program ?? "");
			procedureName = String(args.procedure ?? "Main");
			stopOnEntry = Boolean(args.stopOnEntry);
			steps = buildSteps(Array.isArray(args.parameters) ? args.parameters : []);
			stepCursor = 0;
			respond(req, {});
			break;
		}

		case "setBreakpoints": {
			const path = String(req.arguments?.source?.path ?? "");
			const reqBps: any[] = Array.isArray(req.arguments?.breakpoints) ? req.arguments.breakpoints : [];
			const lines = reqBps.map((b) => Number(b.line)).filter((n) => Number.isInteger(n) && n >= 1);
			breakpoints.set(path, lines);
			respond(req, {
				breakpoints: lines.map((line) => ({ verified: true, line })),
			});
			break;
		}

		case "configurationDone": {
			respond(req, {});
			const fileBps = new Set(breakpoints.get(programPath) ?? []);
			if (stopOnEntry) {
				stepCursor = 0;
				sendStop("entry");
				break;
			}
			const hitIdx = steps.findIndex((s) => fileBps.has(s.line));
			if (hitIdx >= 0) {
				stepCursor = hitIdx;
				sendStop("breakpoint");
			} else {
				finishRun();
			}
			break;
		}

		case "stackTrace": {
			const cur = steps[stepCursor] ?? steps[0]!;
			respond(req, {
				stackFrames: [
					{
						id: stepCursor + 1,
						name: cur.frameName,
						source: { path: programPath },
						line: cur.line,
						column: 1,
					},
				],
				totalFrames: 1,
			});
			break;
		}

		case "scopes":
			respond(req, {
				scopes: [{ name: "Locals", variablesReference: 100 + stepCursor, expensive: false }],
			});
			break;

		case "variables": {
			const ref = Number(req.arguments?.variablesReference ?? 0);
			const cur = steps[stepCursor] ?? steps[0]!;
			if (ref === 100 + stepCursor) {
				const vars = Object.entries(cur.locals).map(([name, val]) => {
					if (Array.isArray(val)) {
						return { name, value: `Array(${val.length})`, type: "array", variablesReference: val.length ? 200 : 0 };
					}
					if (val && typeof val === "object") {
						return { name, value: `Object(${Object.keys(val).length})`, type: "object", variablesReference: 300 };
					}
					return { name, value: JSON.stringify(val), type: typeof val, variablesReference: 0 };
				});
				respond(req, { variables: vars });
			} else if (ref === 200) {
				const arr = (cur.locals.aRows as unknown[]) ?? [];
				respond(req, {
					variables: arr.map((item, idx) => ({ name: `[${idx + 1}]`, value: JSON.stringify(item), type: "array", variablesReference: 0 })),
				});
			} else if (ref === 300) {
				const obj = (cur.locals.oRule as Record<string, unknown>) ?? {};
				respond(req, {
					variables: Object.entries(obj).map(([k, v]) => ({ name: k, value: JSON.stringify(v), type: typeof v, variablesReference: 0 })),
				});
			} else {
				respond(req, { variables: [] });
			}
			break;
		}

		case "evaluate": {
			const expr = String(req.arguments?.expression ?? "").trim();
			const cur = steps[stepCursor] ?? steps[0]!;
			const hit = Object.entries(cur.locals).find(([k]) => k.toLowerCase() === expr.toLowerCase());
			if (hit) {
				respond(req, { result: JSON.stringify(hit[1]), type: typeof hit[1], variablesReference: 0 });
			} else {
				respond(req, { result: `eval(${expr})`, type: "string", variablesReference: 0 });
			}
			break;
		}

		case "next":
		case "stepIn":
		case "stepOut":
			respond(req, {});
			if (stepCursor + 1 < steps.length) {
				stepCursor++;
				sendStop("step");
			} else {
				finishRun();
			}
			break;

		case "stepBack":
			respond(req, {});
			stepCursor = Math.max(0, stepCursor - 1);
			sendStop("step");
			break;

		case "continue": {
			respond(req, { allThreadsContinued: true });
			const fileBps = new Set(breakpoints.get(programPath) ?? []);
			let nextHit = -1;
			for (let i = stepCursor + 1; i < steps.length; i++) {
				if (fileBps.has(steps[i]!.line)) {
					nextHit = i;
					break;
				}
			}
			if (nextHit >= 0) {
				stepCursor = nextHit;
				sendStop("breakpoint");
			} else {
				finishRun();
			}
			break;
		}

		case "pause":
			respond(req, {});
			sendStop("pause");
			break;

		case "disconnect":
			respond(req, {});
			setTimeout(() => process.exit(0), 10);
			break;

		default:
			respond(req, {}, false, `Unknown command: ${req.command}`);
	}
}

const reader = createFrameReader(handleMessage);
process.stdin.on("data", (chunk: Buffer) => reader(chunk));
process.stdin.on("end", () => process.exit(0));
