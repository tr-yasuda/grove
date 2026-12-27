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
import { z } from "zod";
import { buildTool } from "./launchers.ts";
import {
  buildDirectories,
  buildModuleVersion,
  isUnavailableBuildPath,
  modulePathSchema,
  parentDirectories,
  statIfPresent,
} from "./moduleTarget.ts";

const settingsFiles = ["settings.gradle", "settings.gradle.kts"];
export const gradleFiles = [
  "build.gradle",
  "build.gradle.kts",
  ...settingsFiles,
];

const MAX_GRADLE_OPTION_UTF16 = 512;
const gradleOption = z
  .string()
  .min(1)
  .max(MAX_GRADLE_OPTION_UTF16)
  .refine(
    (value) =>
      value === value.trim() &&
      !value.startsWith("-") &&
      !/\p{Cc}/u.test(value),
  );

export const gradleDependencyQuerySchema = z
  .strictObject({
    modulePath: modulePathSchema.optional(),
    configuration: gradleOption.optional(),
    dependency: gradleOption.optional(),
  })
  .refine(({ configuration, dependency }) => !dependency || !!configuration);

export type GradleDependencyQuery = z.infer<typeof gradleDependencyQuerySchema>;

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

export async function findGradleDependencyJob(
  root: string,
  query: GradleDependencyQuery,
) {
  const { modulePath, configuration, dependency } =
    gradleDependencyQuerySchema.parse(query);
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

    const args = [
      "--offline",
      "--no-daemon",
      "--no-scan",
      "--console=plain",
      dependency ? "dependencyInsight" : "dependencies",
    ];
    if (configuration) args.push(`--configuration=${configuration}`);
    if (dependency) args.push(`--dependency=${dependency}`);
    const key = createHash("sha256")
      .update(JSON.stringify([exe, args, modulePath]))
      .digest("hex");
    return {
      key,
      group: "Gradle",
      command: [exe, ...args].map(commandArgument).join(" "),
      cwd,
      exe,
      args,
      modulePath,
      moduleInputs,
      installedLauncher,
      moduleVersion,
    };
  } catch (error) {
    if (!isUnavailableBuildPath(error)) throw error;
  }
}
