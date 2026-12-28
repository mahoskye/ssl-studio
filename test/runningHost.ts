// The app's own browser host with a page that was built for the tests: `bun test/runningHost.ts <page> <folder> [folder …]`.
import { startWebHost } from "../src/bun/web";

const [page, ...folders] = process.argv.slice(2);
const { stop } = startWebHost({ dist: page!, folder: folders.length > 1 ? folders : folders[0]! });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => (stop(), process.exit(0)));
