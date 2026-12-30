import { defineConfig, type Plugin } from "vite";
import solid from "@solidjs/vite-plugin";
import { resolve } from "node:path";
import { existsSync } from "node:fs";

const devkit = resolve(import.meta.dirname, ".hutch/devkit");
// The browser host (`hutch run web`) builds without the devkit projected.
const aliases = existsSync(devkit)
	? (await import("./.hutch/devkit/api/config/electrobun-vite.ts")).electrobunViteAliases(devkit)
	: {};

/** Styles are waited for before anything is drawn when they stand in the head, and the window's frame needs none. */
const stylesLast: Plugin = {
	name: "styles-last",
	enforce: "post",
	transformIndexHtml: {
		order: "post",
		handler(html) {
			const links = html.match(/\s*<link rel="stylesheet"[^>]*>/g) ?? [];
			return links.reduce((page, link) => page.replace(link, ""), html).replace("</body>", `${links.map((link) => `\t${link.trim()}\n\t`).join("")}</body>`);
		},
	},
};

export default defineConfig({
	plugins: [solid(), stylesLast],
	resolve: { alias: aliases },
	root: "src/view",
	base: "./",
	build: {
		outDir: "../../dist",
		emptyOutDir: true,
		chunkSizeWarningLimit: 8000,
		minify: process.env.NO_MINIFY ? false : "oxc",
	},
});
