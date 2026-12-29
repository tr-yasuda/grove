import { spawn } from "node:child_process";
import { delimiter, dirname, extname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { takeCoverage } from "node:v8";
import { assertOwner } from "../git/worktrees.ts";
import type { QuarkusHome } from "./home.ts";
import { quarkusDevTarget, type QuarkusDevTarget } from "./target.ts";

export type QuarkusLaunch = {
  target: QuarkusDevTarget;
  repository: string;
  home: QuarkusHome;
  mavenRepository: string;
  args: string[];
};

export type QuarkusGuardianEvent =
  | { kind: "spawned" }
  | { kind: "changed" }
  | { kind: "launch" }
  | { kind: "exit"; code: number | null; signal: string | null };

const TERM_GRACE_MS = 1_000;
let stopping = false;

function stopGroup() {
  if (stopping) return;
  stopping = true;
  // The guardian leads this group and outlives a blocked Maven or Quarkus JVM.
  process.kill(-process.pid, "SIGTERM");
  setTimeout(() => {
    try {
      // The detached cleaner also covers a main-process crash during stop.
      const cleaner = spawn(
        process.execPath,
        [
          join(
            import.meta.dirname,
            `homeCleanup${extname(import.meta.filename)}`,
          ),
          String(process.pid),
          ...process.argv.slice(2),
        ],
        {
          detached: true,
          stdio: "ignore",
          env: {
            ELECTRON_RUN_AS_NODE: "1",
            NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
          },
        },
      );
      cleaner.once("error", () => {});
      cleaner.unref();
      // Node cannot flush enabled V8 coverage after SIGKILL.
      takeCoverage();
    } finally {
      process.kill(-process.pid, "SIGKILL");
    }
  }, TERM_GRACE_MS);
}

process.on("SIGTERM", stopGroup);
process.once("disconnect", stopGroup);

function report(event: QuarkusGuardianEvent) {
  if (process.connected) process.send?.(event, () => {});
}

async function launch({
  target,
  repository,
  home,
  mavenRepository,
  args,
}: QuarkusLaunch) {
  try {
    await assertOwner(target.cwd, repository);
    const current = await quarkusDevTarget(target.cwd);
    if (!isDeepStrictEqual(current, target))
      throw Error("Launch target changed");
  } catch {
    report({ kind: "changed" });
    stopGroup();
    return;
  }
  if (stopping || !process.connected) return;
  const javaHome = dirname(dirname(target.java.executable));
  const child = spawn(target.launcher.executable, args, {
    cwd: target.cwd,
    env: {
      PATH: [`${javaHome}/bin`, ...target.path].join(delimiter),
      HOME: home.path,
      JAVA_HOME: javaHome,
      // Both Maven and the Quarkus JVM inherit this Java launcher option.
      JDK_JAVA_OPTIONS: `"-Duser.home=${home.path}"`,
      LC_ALL: "C.UTF-8",
      MAVEN_BASEDIR: target.cwd,
      MAVEN_USER_HOME: dirname(mavenRepository),
      MAVEN_SKIP_RC: "true",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  child.once("spawn", () => report({ kind: "spawned" }));
  child.once("error", () => {
    report({ kind: "launch" });
    stopGroup();
  });
  child.once("exit", (code, signal) => {
    report({ kind: "exit", code, signal });
    stopGroup();
  });
}

if (!process.connected || !process.send) stopGroup();
process.on("message", (message: QuarkusLaunch | "stop") => {
  if (message === "stop") {
    stopGroup();
    return;
  }
  void launch(message).catch(() => {
    report({ kind: "launch" });
    stopGroup();
  });
});
