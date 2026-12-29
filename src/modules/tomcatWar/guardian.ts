import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { confirmProcessGroupExited } from "../../platform/processGroup.ts";
import { openForRead } from "../git/files.ts";
import { javaEnvironment } from "../java/runTarget.ts";
import type { TomcatWarFailure } from "./contract.ts";
import { tomcatWarLauncher } from "./launcher.ts";
import {
  createTomcatBase,
  removeTomcatBase,
  stageTomcatWar,
  TomcatTargetError,
  type TomcatWarTarget,
} from "./target.ts";

export type TomcatLaunch = {
  target: TomcatWarTarget;
  repository: string;
  requestKey: string;
};

export type GuardianMessage =
  | { kind: "staging"; directory: string }
  | { kind: "launched"; pid: number }
  | { kind: "deployed"; port: number }
  | { kind: "finished"; error?: TomcatWarFailure; cleaned: boolean };

const STARTUP_LIMIT_MS = 45_000;
const STOP_GRACE_MS = 2_000;
const DEPLOYMENT_POLL_MS = 100;
const MAX_STATUS_BYTES = 16;

async function deploymentStatus(base: string) {
  const report = await openForRead(join(base, "status")).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    },
  );
  if (!report) return;
  try {
    const buffer = Buffer.alloc(MAX_STATUS_BYTES);
    const { bytesRead } = await report.read(buffer);
    if (bytesRead === MAX_STATUS_BYTES) throw Error("Invalid Tomcat status");
    return buffer.toString("ascii", 0, bytesRead);
  } finally {
    await report.close();
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

function publish(message: GuardianMessage) {
  if (process.connected) process.send?.(message, () => {});
}

async function hostTomcat(launch: TomcatLaunch, stop: AbortSignal) {
  const { repository, target, requestKey } = launch;
  let base: string | undefined;
  let child: ChildProcess | undefined;
  let exited: Promise<void> | undefined;
  let failure: TomcatWarFailure | undefined;
  const deadline = AbortSignal.timeout(STARTUP_LIMIT_MS);
  const startup = AbortSignal.any([deadline, stop]);
  try {
    startup.throwIfAborted();
    base = await createTomcatBase(target.cwd, repository);
    publish({ kind: "staging", directory: base });
    const { stagedWar, stagedSource } = await stageTomcatWar(
      base,
      target,
      tomcatWarLauncher,
      startup,
    );
    startup.throwIfAborted();
    child = spawn(
      target.java.executable,
      [
        "-Xmx512m",
        "-Dfile.encoding=UTF-8",
        "-Dcatalina.useNaming=false",
        `-Djava.io.tmpdir=${base}`,
        `-Duser.home=${base}`,
        "--class-path",
        join(base, "jars", "*"),
        stagedSource,
        base,
        stagedWar,
        target.tomcatVersion,
        requestKey,
      ],
      {
        cwd: base,
        env: {
          HOME: base,
          LC_ALL: javaEnvironment().LC_ALL,
        },
        detached: true,
        stdio: ["pipe", "inherit", "inherit"],
      },
    );
    const java = child;
    let ended = false;
    exited = new Promise<void>((resolve) => {
      const done = () => {
        ended = true;
        resolve();
      };
      java.once("exit", done);
      java.once("error", done);
    });
    if (!child.pid) throw new TomcatTargetError("startup");
    publish({ kind: "launched", pid: child.pid });
    let status = await deploymentStatus(base);
    while (status === undefined && !ended) {
      await delay(DEPLOYMENT_POLL_MS, undefined, { signal: startup });
      status = await deploymentStatus(base);
    }
    startup.throwIfAborted();
    if (status === "changed" || status === "deployment")
      throw new TomcatTargetError(status);
    if (
      ended ||
      !status ||
      !/^\d{1,5}$/.test(status) ||
      Number(status) < 1 ||
      Number(status) > 65535
    )
      throw new TomcatTargetError("startup");
    publish({ kind: "deployed", port: Number(status) });
    const stopped = new Promise<void>((resolve) => {
      if (stop.aborted) resolve();
      else stop.addEventListener("abort", () => resolve(), { once: true });
    });
    await Promise.race([exited, stopped]);
    if (!stop.aborted) failure = "exited";
  } catch (error) {
    if (!stop.aborted)
      failure = deadline.aborted
        ? "timeout"
        : error instanceof TomcatTargetError
          ? error.kind
          : "startup";
  }

  try {
    if (child?.pid) {
      signalGroup(child.pid, "SIGTERM");
      await Promise.race([
        exited,
        delay(STOP_GRACE_MS, undefined, { ref: false }),
      ]);
      signalGroup(child.pid, "SIGKILL");
      if (!(await confirmProcessGroupExited(child.pid)))
        throw Error("Tomcat still running");
    }
    if (base) await removeTomcatBase(base);
    publish({ kind: "finished", error: failure, cleaned: true });
  } catch {
    publish({ kind: "finished", error: failure, cleaned: false });
  } finally {
    child?.stdin?.destroy();
    child?.unref();
  }
}

const stop = new AbortController();
process.on("message", (command) => {
  if (command === "stop") stop.abort();
});
process.once("disconnect", () => stop.abort());
process.once("message", (launch: TomcatLaunch) => {
  void hostTomcat(launch, stop.signal).finally(() => {
    if (process.connected) process.disconnect?.();
  });
});
