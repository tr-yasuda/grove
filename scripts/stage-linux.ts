import { logger } from "../src/platform/logger.ts";
// Produce a local runnable directory. Never overwrite an earlier installation.
import {
	cpSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
	readdirSync,
} from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
process.chdir(fileURLToPath(new URL("..", import.meta.url)));
if (process.platform !== "linux" || process.env.ELECTRON_OVERRIDE_DIST_PATH)
	throw Error(
		"Run on Linux with npm's Electron. On NixOS use npm start in nix-shell.",
	);
// Electron can defer downloading the runtime until its first import.
require("electron");
const pkg = require("../package.json");
const root = `release/grove-${pkg.version}-${process.arch}`;
mkdirSync("release", { recursive: true });
mkdirSync(root);
cpSync("node_modules/electron/dist", root, { recursive: true });
renameSync(join(root, "electron"), join(root, "grove"));
const app = join(root, "resources/app");
mkdirSync(app);
for (const dir of ["dist", "out"])
	cpSync(dir, join(app, dir), { recursive: true });
writeFileSync(
	join(app, "package.json"),
	JSON.stringify({
		name: pkg.name,
		version: pkg.version,
		main: pkg.main,
		type: pkg.type,
	}),
);
type PackageMetadata = {
	dev?: boolean;
	optional?: boolean;
	version?: string;
	license?: string;
	dependencies?: Record<string, string>;
};
const { packages }: { packages: Record<string, PackageMetadata> } = JSON.parse(
	readFileSync("package-lock.json", "utf8"),
);
for (const [dir, meta] of Object.entries(packages)) {
	if (!dir || meta.dev || meta.optional) continue;
	const folder = join(root, "notices", dir);
	mkdirSync(folder, { recursive: true });
	for (const file of readdirSync(dir))
		if (/^(licen[sc]e|notice|copyright)/i.test(file))
			cpSync(join(dir, file), join(folder, file), { recursive: true });
	writeFileSync(
		join(folder, "version.txt"),
		`${meta.version} ${meta.license}\n`,
	);
}
// Runtime imports in the main process. The renderer already bundles its dependencies.
const copied = new Set();
function copy(dir: string) {
	if (copied.has(dir)) return;
	copied.add(dir);
	const meta = packages[dir];
	if (!meta) throw Error(`Missing runtime dependency ${dir}`);
	cpSync(dir, join(app, dir), {
		recursive: true,
		filter: (source) => {
			if (source === dir) return true;
			if (
				dir === "node_modules/node-pty" &&
				/^(prebuilds|deps|third_party|scripts|src|typings)$/.test(
					basename(source),
				)
			)
				return false;
			return basename(source) !== "node_modules";
		},
	});
	for (const name of Object.keys(meta.dependencies ?? {})) {
		const nested = `${dir}/node_modules/${name}`;
		copy(packages[nested] ? nested : `node_modules/${name}`);
	}
}
for (const name of ["editorconfig", "node-pty", "loglevel", "zod"])
	copy(`node_modules/${name}`);
logger.info(join(root, "grove"));
