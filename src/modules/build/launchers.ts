import { statIfPresent } from "../../platform/statIfPresent.ts";
import { accessSync, constants, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { read } from "../../git.ts";
import {
  buildModuleVersion,
  isUnavailableBuildPath,
  modulePathSchema,
} from "./moduleTarget.ts";

const packageManagerFiles = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
];

export async function packageManifest(directory: string) {
  try {
    return JSON.parse(await read(directory, "package.json")) as {
      packageManager?: unknown;
      scripts?: unknown;
    } | null;
  } catch {
    return undefined;
  }
}

export async function scriptManager(
  cwd: string,
  ancestors: string[],
  localFiles: Set<string>,
  manifest: Awaited<ReturnType<typeof packageManifest>>,
) {
  const inputs: string[] = [];
  for (const directory of [cwd, ...ancestors]) {
    const configuration = packageManagerFiles.map((file) =>
      join(directory, file),
    );
    inputs.push(...configuration.map((file) => relative(cwd, file)));
    if (ancestors.length && !buildModuleVersion(cwd, configuration)) return;
    const files =
      directory === cwd
        ? localFiles
        : new Set(
            packageManagerFiles.filter((file) =>
              statIfPresent(join(directory, file))?.isFile(),
            ),
          );
    const pin =
      directory === cwd
        ? manifest?.packageManager
        : files.has("package.json")
          ? (await packageManifest(directory))?.packageManager
          : undefined;
    if (pin !== undefined) {
      // Never use an arbitrary packageManager value as the executable.
      const manager =
        typeof pin === "string"
          ? /^(pnpm|npm|yarn|bun)@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(
              pin,
            )?.[1]
          : undefined;
      return manager && { manager, pin, inputs };
    }
    if (files.has("pnpm-lock.yaml") || files.has("pnpm-workspace.yaml"))
      return { manager: "pnpm", inputs };
    if (files.has("yarn.lock")) return { manager: "yarn", inputs };
    if (files.has("bun.lock") || files.has("bun.lockb"))
      return { manager: "bun", inputs };
    if (files.has("package-lock.json")) return { manager: "npm", inputs };
  }
  return { manager: "npm", inputs };
}

export function buildTool(
  cwd: string,
  ancestors: string[],
  localFiles: Set<string>,
  name: string,
  wrapper: string,
) {
  if (ancestors.length === 0)
    return { exe: localFiles.has(wrapper) ? `./${wrapper}` : name, inputs: [] };
  const inputs: string[] = [];
  for (const directory of [cwd, ...ancestors]) {
    const path = relative(cwd, join(directory, wrapper));
    inputs.push(path);
    if (statIfPresent(resolve(cwd, path)))
      return { exe: directory === cwd ? `./${path}` : path, inputs };
  }
  return { exe: name, inputs };
}

export function installedTypeScriptLauncher(cwd: string, ancestors: string[]) {
  const root = ancestors.at(-1) ?? cwd;
  for (const directory of [cwd, ...ancestors]) {
    try {
      const launcher = realpathSync(
        join(directory, "node_modules", ".bin", "tsc"),
      );
      if (
        !modulePathSchema.safeParse(
          relative(root, launcher).split(sep).join("/"),
        ).success
      )
        continue;
      if (!statIfPresent(launcher)?.isFile()) continue;
      accessSync(launcher, constants.X_OK);
      const path = relative(cwd, launcher).split(sep).join("/");
      return { exe: path.startsWith("../") ? path : "./" + path, launcher };
    } catch (error) {
      if (!isUnavailableBuildPath(error)) throw error;
    }
  }
}
