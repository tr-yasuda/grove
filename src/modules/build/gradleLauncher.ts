import { statIfPresent } from "../../platform/statIfPresent.ts";
import { createHash } from "node:crypto";
import { accessSync, constants, realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  parse,
  resolve,
} from "node:path";
import { buildTool } from "./launchers.ts";
import {
  buildDirectories,
  buildModuleVersion,
  isUnavailableBuildPath,
  parentDirectories,
} from "./moduleTarget.ts";

const settingsFiles = ["settings.gradle", "settings.gradle.kts"];
export const gradleFiles = [
  "build.gradle",
  "build.gradle.kts",
  ...settingsFiles,
];

function commandArgument(argument: string) {
  return /^[\w./:=+-]+$/u.test(argument)
    ? argument
    : "'" + argument.replaceAll("'", "'\\''") + "'";
}

function installedGradle() {
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(directory)) continue;
    try {
      const executable = realpathSync(join(directory, "gradle"));
      if (!statIfPresent(executable)?.isFile()) continue;
      accessSync(executable, constants.X_OK);
      return executable;
    } catch (error) {
      if (!isUnavailableBuildPath(error)) throw error;
    }
  }
}

export async function findGradleLauncher(root: string, modulePath?: string) {
  const module = modulePath
    ? (await buildDirectories(root, gradleFiles)).find(
        ({ path }) => path === modulePath,
      )
    : undefined;
  if (modulePath && !module) return;
  const cwd = resolve(root, modulePath ?? ".");
  if (!buildModuleVersion(cwd)) return;
  try {
    const files = new Set(
      (await readdir(cwd, { withFileTypes: true }))
        .filter((file) => file.isFile())
        .map((file) => file.name),
    );
    if (
      !gradleFiles.some(
        (file) => files.has(file) && (!module || module.definitions.has(file)),
      )
    )
      return;

    const worktree = resolve(root);
    const ancestors = parentDirectories(cwd, worktree);
    const gradleDirectories = [cwd, ...ancestors];
    const hasWorktreeSettings = gradleDirectories.some((directory) =>
      settingsFiles.some((file) =>
        statIfPresent(join(directory, file))?.isFile(),
      ),
    );
    // An unqualified Gradle invocation can discover settings above the worktree.
    const outerSettings = hasWorktreeSettings
      ? []
      : parentDirectories(worktree, parse(worktree).root).flatMap((directory) =>
          settingsFiles.map((file) => join(directory, file)),
        );
    if (outerSettings.some((file) => statIfPresent(file))) return;
    const launcher = buildTool(cwd, ancestors, files, "gradle", "gradlew");
    const installedLauncher =
      launcher.exe === "gradle" ? installedGradle() : undefined;
    if (launcher.exe === "gradle" && !installedLauncher) return;
    const exe = installedLauncher ?? launcher.exe;
    const moduleInputs = [
      ...gradleDirectories.flatMap((directory) =>
        [...gradleFiles, "gradle.properties"].map((file) =>
          join(directory, file),
        ),
      ),
      ...launcher.inputs.map((file) => resolve(cwd, file)),
      ...outerSettings,
    ];
    if (ancestors.length === 0) moduleInputs.push(join(cwd, "gradlew"));
    if (!installedLauncher) {
      const wrapper = join(dirname(resolve(cwd, exe)), "gradle", "wrapper");
      moduleInputs.push(
        join(wrapper, "gradle-wrapper.properties"),
        join(wrapper, "gradle-wrapper.jar"),
      );
    }
    const moduleVersion = buildModuleVersion(
      cwd,
      moduleInputs,
      installedLauncher,
    );
    if (!moduleVersion) return;

    return {
      cwd,
      exe,
      modulePath,
      moduleVersion,
      moduleInputs,
      installedLauncher,
    };
  } catch (error) {
    if (!isUnavailableBuildPath(error)) throw error;
  }
}

export function describeGradleJob(
  launcher: NonNullable<Awaited<ReturnType<typeof findGradleLauncher>>>,
  args: string[],
  displayedArgs = args,
) {
  const { exe, modulePath } = launcher;
  const key = createHash("sha256")
    .update(JSON.stringify([exe, args, modulePath]))
    .digest("hex");
  return {
    ...launcher,
    key,
    group: "Gradle",
    command: [exe, ...displayedArgs].map(commandArgument).join(" "),
    args,
  };
}
