import config from "./astro.config.mjs";

const supported = new Set(["output", "site", "base", "trailingSlash"]);
if (
	!config ||
	typeof config !== "object" ||
	Array.isArray(config) ||
	Object.keys(config).some((key) => !supported.has(key)) ||
	(config.output !== undefined && config.output !== "static")
) {
	const reason =
		"Studio supports static Astro configuration with only site, base, and trailingSlash.";
	console.error(reason);
	throw new Error(reason);
}

export default {
	site: config.site,
	base: config.base,
	trailingSlash: config.trailingSlash,
	output: "static",
	publicDir: "../assets",
	outDir: "./.studio-output",
	cacheDir: "./.astro-cache",
	vite: {
		cacheDir: "./.vite-cache",
		resolve: { preserveSymlinks: true },
		// Vite 6 clears merged optimizer entries when disabled is set explicitly.
		optimizeDeps: { disabled: true },
		ssr: { optimizeDeps: { disabled: true } },
	},
};
