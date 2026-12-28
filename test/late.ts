// A slow machine on purpose. A test that takes something for done after a fixed wait passes on a quick machine and
// fails on a busy one, with nothing broken in the app. These switches make every answer late, so that such a test
// fails here and now:
//
//   SSL_STUDIO_LATE=80           each answer of a stand-in backend comes 80 ms later
//   SSL_STUDIO_LATE=0,120        by turns, so that an answer overtakes the one asked for before it
//   SSL_STUDIO_LATE_PROGRAMS=200 git, the language server, the runner and opencode begin 200 ms later (not on Windows)
//
// A test that fails then goes by the clock, or the app has a race: see the testing skill. The preload
// (test/setupSolid.ts) puts them in place before any test file is read; without the variables nothing is changed.
const waits = (process.env.SSL_STUDIO_LATE ?? "").split(",").filter(Boolean).map(Number).filter((ms) => ms >= 0);
// As it is now: a test may put a clock of its own in its place.
const later = globalThis.setTimeout;

/** What the view has asked and has no answer to yet, by the connection it asked on. */
const asked = new Map<object, Set<unknown>>();
/** The answers that are on their way because this run makes them late. */
let held = 0;
let whenNone: (() => void)[] = [];
/** Runs `next` when no answer is on its way: at once where none is late. */
export function whenDelivered(next: () => void): void {
	if (held) whenNone.push(next);
	else next();
}

/**
 * Waits until the view has its answer to everything it asked of the stand-in backend, and to what it asked next for that:
 * what a test takes for done after a wait of so many milliseconds is not done yet on a busy machine. An answer that a
 * test holds back is not waited for longer than `most`.
 */
export async function allAnswered(most = 1000): Promise<void> {
	const open = () => [...asked].some(([socket, ids]) => ids.size > 0 && ((socket as any).readyState ?? 1) === 1);
	const end = performance.now() + most;
	// Nothing asked three times running: what an answer sets off is asked in the next step, or the one after it.
	for (let quiet = 0; quiet < 3 && performance.now() < end; quiet = open() ? 0 : quiet + 1) await new Promise<void>((done) => later(done, 1));
}

/**
 * Waits until every answer that the stand-in has given is there, and what was asked next for it. Where a test holds an
 * answer back this does not wait for that one, as `allAnswered` does.
 */
export async function allDelivered(): Promise<void> {
	for (let quiet = 0; quiet < 5; quiet = held ? 0 : quiet + 1) await new Promise<void>((done) => later(done, 1));
}

/** Every stand-in of the web socket goes through here on its way to the view: `globalThis.WebSocket = Stand-in`. */
export function answersComeLate(): void {
	let turn = 0;
	const through = (Socket: any) =>
		new Proxy(Socket, {
			construct(target, args) {
				const socket = new target(...args);
				const waiting = new Set<unknown>();
				asked.set(socket, waiting);
				const send = socket.send?.bind(socket);
				if (send)
					socket.send = (raw: string) => {
						const id = /^\{"id":(\d+)/.exec(String(raw))?.[1];
						if (id) waiting.add(id);
						return send(raw);
					};
				const listen = socket.addEventListener.bind(socket);
				socket.addEventListener = (type: string, listener: (event: any) => void, ...rest: unknown[]) => {
					if (type !== "message") return listen(type, listener, ...rest);
					return listen(
						type,
						(event: { data: unknown }) => {
							// What the backend says of its own accord comes when it does. An answer is the one with an id.
							const id = /^\{"id":(\d+)/.exec(String(event.data))?.[1];
							if (!id || !waits.length) return waiting.delete(id), listener(event);
							held++;
							later(() => {
								waiting.delete(id);
								try {
									if ((socket.readyState ?? 1) === 1) listener(event);
								} finally {
									if (--held === 0) for (const next of whenNone.splice(0)) next();
								}
							}, waits[turn++ % waits.length]);
						},
						...rest,
					);
				};
				return socket;
			},
		});
	const real = globalThis.WebSocket as any;
	let current = real;
	Object.defineProperty(globalThis, "WebSocket", {
		configurable: true,
		get: () => current,
		set: (Socket: any) => {
			if (Socket === current) return;
			// The system's own is a real connection: it is as late as it is.
			current = Socket === real || typeof Socket !== "function" ? Socket : through(Socket);
		},
	});
}

/** Every program that the app starts sleeps before it goes on. What a test runs to the end itself (`Bun.spawnSync`) does not. */
export function programsStartLate(): void {
	const ms = Number(process.env.SSL_STUDIO_LATE_PROGRAMS ?? 0);
	if (!(ms > 0) || process.platform === "win32") return;
	const start = Bun.spawn as (...args: any[]) => any;
	(Bun as any).spawn = (...args: any[]) => {
		const [first, options] = Array.isArray(args[0]) ? [args[0] as string[], args[1]] : [args[0].cmd as string[], args[0]];
		// A program that is not there is refused at once, as ever.
		if (!Bun.which(first[0]!, { PATH: options?.env?.PATH ?? process.env.PATH, cwd: options?.cwd })) return start(...args);
		const command = ["/bin/sh", "-c", `/bin/sleep ${ms / 1000}; exec "$0" "$@"`, ...first];
		return Array.isArray(args[0]) ? start(command, ...args.slice(1)) : start({ ...args[0], cmd: command });
	};
}
