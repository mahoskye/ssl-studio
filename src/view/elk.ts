// The engine that lays out the call graph and plan charts. It is a quarter of all the code the app has, and most days
// start with neither: it is read when the first chart is laid out, not while the window is waited for.
type Engine = { layout(graph: any): Promise<any> };

let engine: Promise<Engine> | null = null;

type Part = { layoutOptions?: Record<string, string>; children?: Part[] };
const PULLED_TOGETHER = "elk.layered.compaction.postCompaction.strategy";
/** The same graph with its rows left where they fell. */
const leftWide = <T extends Part>({ ...part }: T): T => {
	if (part.layoutOptions?.[PULLED_TOGETHER]) part.layoutOptions = { ...part.layoutOptions, [PULLED_TOGETHER]: "NONE" };
	if (part.children) part.children = part.children.map(leftWide);
	return part;
};

export const elk: Engine = {
	async layout(graph) {
		engine ??= import("elkjs/lib/elk.bundled.js").then(({ default: ELK }) => new ELK() as Engine);
		const loading = engine;
		const loaded = await loading.catch((err) => {
			// Not kept: the next chart asks for it again.
			if (engine === loading) engine = null;
			throw err;
		});
		// Where it pulls the rows together it ends for some charts with "Invalid hitboxes for scanline constraint
		// calculation", as for two ways into a stage from left to right. Those are drawn a little wider.
		return loaded.layout(graph).catch(() => loaded.layout(leftWide(graph)));
	},
};
