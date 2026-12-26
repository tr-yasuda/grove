import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { read } from "../../git.ts";
import { z } from "zod";

export const taskKeySchema = z.string().regex(/^[0-9a-f]{64}$/);
export type Job = {
  key: string;
  group: string;
  command: string;
  script?: string;
};
type ExecutableJob = Job & { exe: string; args: string[] };

// An explicit project pin takes priority over stale lockfiles. Only the
// allowlisted executable name may reach spawn, never the version or URL.
function scriptManager(pin: unknown, files: Set<string>) {
  if (pin !== undefined) {
    if (typeof pin !== "string") return;
    return /^(pnpm|npm|yarn|bun)@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(
      pin,
    )?.[1];
  }
  if (files.has("pnpm-lock.yaml") || files.has("pnpm-workspace.yaml"))
    return "pnpm";
  if (files.has("yarn.lock")) return "yarn";
  if (files.has("bun.lock") || files.has("bun.lockb")) return "bun";
  return "npm";
}

// Only generated argv may leave this module. A renderer cannot supply a shell command.
export async function jobs(cwd: string) {
  const files = new Set(
    (await readdir(cwd, { withFileTypes: true }))
      .filter((f) => f.isFile())
      .map((f) => f.name),
  );
  const discoveredJobs: ExecutableJob[] = [];
  function add(
    group: string,
    exe: string,
    args: string[],
    script?: string,
    managerPin?: unknown,
  ) {
    const key = createHash("sha256")
      .update(JSON.stringify([exe, args, script, managerPin]))
      .digest("hex");
    discoveredJobs.push({
      key,
      group,
      exe,
      args,
      command: [exe, ...args].join(" "),
      script,
    });
  }
  if (files.has("package.json")) {
    const text = await read(cwd, "package.json");
    let manifest: { packageManager?: unknown; scripts?: unknown } | undefined;
    try {
      manifest = JSON.parse(text);
    } catch {
      /* Invalid JSON is diagnosed in the editor. */
    }
    const manager = scriptManager(manifest?.packageManager, files);
    const scripts = manifest?.scripts;
    if (
      manager &&
      scripts &&
      typeof scripts === "object" &&
      !Array.isArray(scripts)
    )
      for (const [name, script] of Object.entries(scripts)) {
        if (typeof script === "string" && /^[a-zA-Z0-9_][\w.:/-]*$/.test(name))
          add(
            manager,
            manager,
            ["run", name],
            script,
            manifest?.packageManager,
          );
      }
  }
  const group = (name: string, bin: string, commands: string[]) => {
    for (const cmd of commands) add(name, bin, cmd.split(" "));
  };
  if (files.has("pom.xml"))
    group("Maven", files.has("mvnw") ? "./mvnw" : "mvn", [
      "compile",
      "test",
      "package",
      "verify",
    ]);
  if (
    [
      "build.gradle",
      "build.gradle.kts",
      "settings.gradle",
      "settings.gradle.kts",
    ].some((f) => files.has(f))
  )
    group("Gradle", files.has("gradlew") ? "./gradlew" : "gradle", [
      "tasks",
      "build",
      "test",
      "check",
    ]);
  if (files.has("build.xml"))
    group("Ant", "ant", ["-projecthelp", "compile", "test"]);
  if (files.has("Cargo.toml"))
    group("Cargo", "cargo", ["check", "test", "clippy", "build"]);
  if (files.has("go.mod"))
    group("Go", "go", ["test ./...", "vet ./...", "build ./..."]);
  if (files.has("tsconfig.json") && files.has("package.json"))
    group("TypeScript", "./node_modules/.bin/tsc", ["--noEmit"]);
  if (files.has("Dockerfile")) group("Docker", "docker", ["build ."]);
  if (
    [
      "docker-compose.yml",
      "docker-compose.yaml",
      "compose.yml",
      "compose.yaml",
    ].some((f) => files.has(f))
  )
    group("Docker Compose", "docker", [
      "compose config --quiet",
      "compose build",
      "compose ps",
    ]);
  if (files.has("pyproject.toml"))
    group("Python", "python3", ["-m pytest", "-m unittest discover"]);
  if (files.has("Makefile")) group("Make", "make", ["all", "test"]);
  if (files.has("CMakeLists.txt"))
    group("CMake", "cmake", ["-S . -B build", "--build build"]);
  return discoveredJobs;
}
export async function availableJobs(cwd: string): Promise<Job[]> {
  return (await jobs(cwd)).map(({ key, group, command, script }) => ({
    key,
    group,
    command,
    script,
  }));
}
