// The engine that lays out the call graph and plan charts. It is a quarter of all the code the app has, and most days
// start with neither: it is read when the first chart is laid out, not while the window is waited for.
type Engine = { layout(graph: any): Promise<any> };

let engine: Promise<Engine> | null = null;

export const elk: Engine = {
	async layout(graph) {
		engine ??= import("elkjs/lib/elk.bundled.js").then(({ default: ELK }) => new ELK() as Engine);
		const loading = engine;
		return (
			await loading.catch((err) => {
				// Not kept: the next chart asks for it again.
				if (engine === loading) engine = null;
				throw err;
			})
		).layout(graph);
	},
};
