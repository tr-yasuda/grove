import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { gradleFiles } from "./gradleLauncher.ts";
import {
  buildTool,
  installedTypeScriptLauncher,
  packageManifest,
  scriptManager,
} from "./launchers.ts";
import {
  buildDirectories,
  buildModuleVersion,
  isUnavailableBuildPath,
  parentDirectories,
  type ModuleDirectory,
} from "./moduleTarget.ts";

const composeFiles = [
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
];
const buildFiles = [
  "package.json",
  "tsconfig.json",
  "pom.xml",
  ...gradleFiles,
  "build.xml",
  "Cargo.toml",
  "go.mod",
  "Dockerfile",
  ...composeFiles,
  "pyproject.toml",
  "Makefile",
  "CMakeLists.txt",
];

export const taskKeySchema = z.string().regex(/^[0-9a-f]{64}$/);
export type Job = {
  key: string;
  group: string;
  command: string;
  script?: string;
  mavenDependencies?: true;
  modulePath?: string;
  moduleVersion?: string;
};
type ExecutableJob = Job & {
  exe: string;
  args: string[];
  cwd: string;
  moduleInputs?: string[];
  installedLauncher?: string;
};

// Only generated argv may leave this module. A renderer cannot supply a shell command.
export async function jobs(root: string, module?: ModuleDirectory) {
  const modulePath = module?.path;
  const cwd = resolve(root, modulePath ?? ".");
  if (modulePath && !buildModuleVersion(cwd)) return [];
  const ancestors = parentDirectories(cwd, resolve(root));
  const files = new Set(
    (await readdir(cwd, { withFileTypes: true }))
      .filter((file) => file.isFile())
      .map((file) => file.name),
  );
  const hasDefinition = (file: string) =>
    files.has(file) && (!module || module.definitions.has(file));
  const discoveredJobs: ExecutableJob[] = [];
  function addTasks(
    group: string,
    exe: string,
    inputs: string[],
    commands: { args: string[]; script?: string; mavenDependencies?: true }[],
    managerPin?: unknown,
    installedLauncher?: string,
  ) {
    const moduleInputs =
      modulePath || commands.some((command) => command.mavenDependencies)
        ? inputs.map((file) => resolve(cwd, file))
        : undefined;
    const moduleVersion =
      moduleInputs && buildModuleVersion(cwd, moduleInputs, installedLauncher);
    if (moduleInputs && !moduleVersion) return;
    for (const { args, script, mavenDependencies } of commands) {
      const identity = [exe, args, script, managerPin];
      // Saved root tasks use the original key. Module keys survive new worktrees.
      if (modulePath) identity.push(modulePath, inputs);
      const key = createHash("sha256")
        .update(JSON.stringify(identity))
        .digest("hex");
      discoveredJobs.push({
        key,
        ...(mavenDependencies && { mavenDependencies }),
        group,
        exe,
        args,
        cwd,
        modulePath,
        moduleVersion,
        moduleInputs,
        installedLauncher,
        command: [exe, ...args].join(" "),
        script,
      });
    }
  }
  if (
    hasDefinition("package.json") &&
    (!modulePath || buildModuleVersion(cwd, [join(cwd, "package.json")]))
  ) {
    const manifest = await packageManifest(cwd);
    const launcher = await scriptManager(cwd, ancestors, files, manifest);
    const scripts = manifest?.scripts;
    if (
      launcher &&
      scripts &&
      typeof scripts === "object" &&
      !Array.isArray(scripts)
    ) {
      const commands: { args: string[]; script: string }[] = [];
      for (const [name, script] of Object.entries(scripts)) {
        if (typeof script === "string" && /^[a-zA-Z0-9_][\w.:/-]*$/.test(name))
          commands.push({ args: ["run", name], script });
      }
      addTasks(
        launcher.manager,
        launcher.manager,
        launcher.inputs,
        commands,
        launcher.pin,
      );
    }
  }
  const group = (
    name: string,
    bin: string,
    inputs: string[],
    commands: string[],
  ) =>
    addTasks(
      name,
      bin,
      inputs,
      commands.map((command) => ({ args: command.split(" ") })),
    );
  if (hasDefinition("pom.xml")) {
    const { exe, inputs } = buildTool(cwd, ancestors, files, "mvn", "mvnw");
    group(
      "Maven",
      exe,
      ["pom.xml", ...inputs],
      ["compile", "test", "package", "verify"],
    );
    addTasks(
      "Maven",
      exe,
      ["pom.xml", ...(modulePath ? inputs : ["mvnw"])],
      [
        {
          mavenDependencies: true,
          args: [
            "-B",
            "-o",
            "-N",
            "-ntp",
            "--file",
            "pom.xml",
            "org.apache.maven.plugins:maven-dependency-plugin:3.10.0:tree",
            "-Dverbose",
            "-Dtokens=standard",
            "-DoutputType=text",
          ],
        },
      ],
    );
  }
  if (gradleFiles.some(hasDefinition)) {
    const { exe, inputs } = buildTool(
      cwd,
      ancestors,
      files,
      "gradle",
      "gradlew",
    );
    group(
      "Gradle",
      exe,
      [...gradleFiles, ...inputs],
      ["tasks", "build", "test", "check"],
    );
  }
  if (hasDefinition("build.xml"))
    group("Ant", "ant", ["build.xml"], ["-projecthelp", "compile", "test"]);
  if (hasDefinition("Cargo.toml"))
    group(
      "Cargo",
      "cargo",
      ["Cargo.toml"],
      ["check", "test", "clippy", "build"],
    );
  if (hasDefinition("go.mod"))
    group("Go", "go", ["go.mod"], ["test ./...", "vet ./...", "build ./..."]);
  if (hasDefinition("tsconfig.json") && hasDefinition("package.json")) {
    const inputs = ["tsconfig.json", "package.json"];
    if (module) {
      const installed = installedTypeScriptLauncher(cwd, ancestors);
      if (installed) {
        addTasks(
          "TypeScript",
          installed.exe,
          inputs,
          [{ args: ["--project", "tsconfig.json", "--noEmit"] }],
          undefined,
          installed.launcher,
        );
      }
    } else group("TypeScript", "./node_modules/.bin/tsc", inputs, ["--noEmit"]);
  }
  if (hasDefinition("Dockerfile"))
    group("Docker", "docker", ["Dockerfile"], ["build ."]);
  if (composeFiles.some(hasDefinition))
    group("Docker Compose", "docker", composeFiles, [
      "compose config --quiet",
      "compose build",
      "compose ps",
    ]);
  if (hasDefinition("pyproject.toml"))
    group(
      "Python",
      "python3",
      ["pyproject.toml"],
      ["-m pytest", "-m unittest discover"],
    );
  if (hasDefinition("Makefile"))
    group(
      "Make",
      "make",
      ["GNUmakefile", "makefile", "Makefile"],
      ["all", "test"],
    );
  if (hasDefinition("CMakeLists.txt"))
    group(
      "CMake",
      "cmake",
      ["CMakeLists.txt"],
      ["-S . -B build", "--build build"],
    );
  return discoveredJobs;
}
export function presentJob({
  key,
  group,
  command,
  script,
  mavenDependencies,
  modulePath,
  moduleVersion,
}: ExecutableJob): Job {
  return {
    key,
    group,
    command,
    script,
    ...(mavenDependencies && { mavenDependencies }),
    ...(modulePath && { modulePath }),
    ...(moduleVersion && { moduleVersion }),
  };
}

export async function availableJobs(cwd: string): Promise<Job[]> {
  return (await jobs(cwd)).map(presentJob);
}

async function* moduleJobs(cwd: string) {
  for (const module of await buildDirectories(cwd, buildFiles)) {
    try {
      yield* await jobs(cwd, module);
    } catch (error) {
      if (!isUnavailableBuildPath(error)) throw error;
    }
  }
}

export async function availableWorktreeJobs(cwd: string): Promise<Job[]> {
  const available = await availableJobs(cwd);
  for await (const job of moduleJobs(cwd)) available.push(presentJob(job));
  return available;
}

export async function findModuleJob(cwd: string, key: string) {
  for await (const job of moduleJobs(cwd)) {
    if (job.key === key) return job;
  }
}

export async function findWorktreeJob(cwd: string, key: string) {
  return (
    (await jobs(cwd)).find((job) => job.key === key) ?? findModuleJob(cwd, key)
  );
}
