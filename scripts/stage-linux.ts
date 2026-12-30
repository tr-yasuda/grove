import { logger } from "../src/platform/logger.ts";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  realpathSync,
  lstatSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const appOnly = process.argv[2] === "--app-only";
const macApp = appOnly && process.platform === "darwin";
if (
  (process.platform !== "linux" && !macApp) ||
  (!appOnly && process.env.ELECTRON_OVERRIDE_DIST_PATH)
)
  throw Error(
    "Run on Linux with pnpm's Electron. On NixOS use pnpm start in nix-shell.",
  );
const pkg = require("../package.json");
const root = appOnly
  ? "release/app-only"
  : `release/grove-${pkg.version}-${process.arch}`;
const electronBinary: string | undefined = appOnly
  ? undefined
  : require("electron");
mkdirSync("release", { recursive: true });
mkdirSync(root);
if (electronBinary) {
  cpSync(dirname(electronBinary), root, { recursive: true });
  renameSync(join(root, "electron"), join(root, "grove"));
}
cpSync("LICENSE", join(root, "LICENSE.grove"));
const app = join(root, "resources/app");
mkdirSync(app, { recursive: true });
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
  name: string;
  version: string;
  license?: string;
  dependencies?: Record<string, string>;
};

// Renderer imports are bundled by Vite. Keep their notices but only ship
// unbundled Node dependencies used by Electron's main process.
const runtimePackages = new Set([
  "@babel/parser",
  "editorconfig",
  "entities",
  "fast-xml-parser",
  "jsonc-parser",
  "node-pty",
  "loglevel",
  "monaco-editor",
  "parse5",
  "slimdom",
  "smol-toml",
  "tar",
  "yaml",
  "zod",
]);
const monacoTypeScript =
  "esm/vs/languages/features/typescript/lib/typescriptServices.js";
const installedModules = resolve("node_modules");
const includedNotices = new Set<string>();

function rejectSymlink(source: string) {
  if (lstatSync(source).isSymbolicLink())
    throw Error(`Unexpected link inside package: ${source}`);
}
function copyNotices(directory: string, metadata: PackageMetadata) {
  if (includedNotices.has(directory)) return;
  includedNotices.add(directory);
  const folder = join(
    root,
    "notices",
    metadata.name,
    encodeURIComponent(metadata.version),
  );
  mkdirSync(folder, { recursive: true });
  for (const file of readdirSync(directory))
    if (
      /^(licen[sc]e|notice|copyright|third[-_ ]?party[-_ ]?notices)/i.test(file)
    )
      cpSync(join(directory, file), join(folder, file), {
        recursive: true,
        filter: (source) => {
          rejectSymlink(source);
          return true;
        },
      });
  writeFileSync(
    join(folder, "version.txt"),
    `${metadata.version} ${metadata.license ?? ""}\n`,
  );
}

// pnpm links each package's dependencies beside its physical directory.
// Resolve those links only at package boundaries and materialize regular
// directories so the release remains portable without pnpm's virtual store.
function stagePackage(
  modules: string,
  name: string,
  destination: string | undefined,
  ancestors = new Set<string>(),
) {
  if (!/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name))
    throw Error(`Invalid package name: ${name}`);
  const directory = realpathSync(join(modules, name));
  if (!directory.startsWith(installedModules + sep))
    throw Error(`Dependency outside node_modules: ${name}`);
  if (ancestors.has(directory)) return;
  const manifest = join(directory, "package.json");
  rejectSymlink(manifest);
  const metadata: PackageMetadata = JSON.parse(readFileSync(manifest, "utf8"));
  if (metadata.name !== name || !/^\d/.test(metadata.version))
    throw Error(`Unexpected installed package: ${name}`);
  copyNotices(directory, metadata);
  const target = destination && join(destination, "node_modules", name);
  if (target) {
    cpSync(directory, target, {
      recursive: true,
      filter: (source) => {
        if (basename(source) === "node_modules") return false;
        if (
          name === "monaco-editor" &&
          source !== directory &&
          source !== manifest
        ) {
          const entry = source
            .slice(directory.length + 1)
            .split(sep)
            .join("/");
          if (
            entry !== monacoTypeScript &&
            !monacoTypeScript.startsWith(`${entry}/`)
          )
            return false;
        }
        if (
          name === "node-pty" &&
          dirname(source) === directory &&
          !/^(build|lib|package\.json|LICENSE)$/.test(basename(source))
        )
          return false;
        rejectSymlink(source);
        return true;
      },
    });
  }
  const siblings = name.startsWith("@")
    ? dirname(dirname(directory))
    : dirname(directory);
  const lineage = new Set(ancestors).add(directory);
  const dependencyDestination = name === "monaco-editor" ? undefined : target;
  for (const dependency of Object.keys(metadata.dependencies ?? {}))
    stagePackage(siblings, dependency, dependencyDestination, lineage);
}
for (const name of Object.keys(pkg.dependencies))
  stagePackage(
    installedModules,
    name,
    runtimePackages.has(name) ? app : undefined,
  );
logger.info(appOnly ? app : join(root, "grove"));
