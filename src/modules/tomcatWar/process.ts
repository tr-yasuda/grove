import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { lstat, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";
import { confirmProcessGroupExited } from "../../platform/processGroup.ts";
import type { TomcatWarFailure, TomcatWarProbe } from "./contract.ts";
import type { GuardianMessage, TomcatLaunch } from "./guardian.ts";
import { removeTomcatBase, type TomcatWarTarget } from "./target.ts";

const MAX_LOG_UNITS = 32 * 1024;
const HTTP_TIMEOUT_MS = 5_000;
const LOG_DRAIN_MS = 250;
const GUARDIAN_STOP_LIMIT_MS = 8_000;

export function appendTomcatLog(previous: string, chunk: string) {
  const combined = previous + chunk;
  const clipped = combined.length > MAX_LOG_UNITS;
  const tail = combined.slice(-MAX_LOG_UNITS);
  return {
    log: /^[\uDC00-\uDFFF]/u.test(tail) ? tail.slice(1) : tail,
    clipped,
  };
}

export function probeTomcatEndpoint(
  port: number,
  requestKey: string,
  verifyReceipt: () => Promise<boolean>,
  signal: AbortSignal,
): Promise<TomcatWarProbe> {
  return new Promise((resolve) => {
    const timer = AbortSignal.timeout(HTTP_TIMEOUT_MS);
    const probe = request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/",
        method: "GET",
        agent: false,
        signal: AbortSignal.any([signal, timer]),
        headers: { "X-Grove-Tomcat-Probe": requestKey },
      },
      (response) => {
        const status = response.statusCode;
        response.destroy();
        void verifyReceipt().then(
          (verified) =>
            resolve(
              verified && status !== undefined
                ? { kind: "response", status }
                : { kind: "unavailable" },
            ),
          () => resolve({ kind: "unavailable" }),
        );
      },
    );
    probe.on("error", () => resolve({ kind: "unavailable" }));
    probe.end();
  });
}

export function startTomcatProcess(
  target: TomcatWarTarget,
  repository: string,
  events: {
    launched: () => void;
    deployed: (port: number) => void;
    log: (chunk: string) => void;
  },
) {
  const guardianPath = `./guardian${extname(import.meta.filename)}`;
  const child = fork(
    fileURLToPath(new URL(guardianPath, import.meta.url)),
    [],
    {
      cwd: import.meta.dirname,
      execArgv: [],
      env: {
        PATH: process.env.PATH,
        JAVA_HOME: process.env.JAVA_HOME,
        ELECTRON_RUN_AS_NODE: "1",
        NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const launch: TomcatLaunch = {
    target,
    repository,
    requestKey: randomUUID(),
  };
  let staging: string | undefined;
  let pid: number | undefined;
  let guardianExited = false;
  let requestStop = () => {};
  const decoders = [new StringDecoder("utf8"), new StringDecoder("utf8")];
  // stdout and stderr can split UTF-8 sequences at different byte positions.
  child.stdout?.on("data", (chunk: Buffer) =>
    events.log(decoders[0].write(chunk)),
  );
  child.stderr?.on("data", (chunk: Buffer) =>
    events.log(decoders[1].write(chunk)),
  );

  const completion = new Promise<{
    error?: TomcatWarFailure;
    cleaned: boolean;
  }>((resolve) => {
    let settled = false;
    let logsClosed = false;
    let drain: NodeJS.Timeout | undefined;
    let stopDeadline: NodeJS.Timeout | undefined;
    function closeLogs() {
      if (logsClosed) return;
      logsClosed = true;
      clearTimeout(drain);
      clearTimeout(stopDeadline);
      child.stdout?.destroy();
      child.stderr?.destroy();
      for (const decoder of decoders) events.log(decoder.end());
    }
    function recover() {
      guardianExited = true;
      closeLogs();
      if (settled) return;
      settled = true;
      void retryCleanup().then((cleaned) =>
        resolve({ error: "startup", cleaned }),
      );
    }
    child.on("message", (message: GuardianMessage) => {
      switch (message.kind) {
        case "staging":
          staging = message.directory;
          break;
        case "launched":
          pid = message.pid;
          events.launched();
          break;
        case "deployed":
          events.deployed(message.port);
          break;
        case "finished":
          if (settled) break;
          settled = true;
          clearTimeout(stopDeadline);
          if (!message.cleaned) closeLogs();
          resolve({ error: message.error, cleaned: message.cleaned });
          break;
      }
    });
    // A descendant can retain a log pipe after the guardian reports cleanup or exits.
    child.once("error", recover);
    child.once("close", recover);
    child.once("exit", () => {
      guardianExited = true;
      clearTimeout(stopDeadline);
      if (!logsClosed) drain = setTimeout(recover, LOG_DRAIN_MS);
    });
    requestStop = () => {
      if (settled || stopDeadline || !child.connected) return;
      child.send("stop", () => {});
      stopDeadline = setTimeout(() => {
        settled = true;
        closeLogs();
        resolve({ cleaned: false });
        child.kill("SIGKILL");
      }, GUARDIAN_STOP_LIMIT_MS);
    };
  });
  child.send(launch, (failure) => {
    if (failure) child.kill();
  });

  async function retryCleanup() {
    if (!guardianExited && child.pid !== undefined) return false;
    try {
      if (pid !== undefined && !(await confirmProcessGroupExited(pid)))
        return false;
      if (staging) await removeTomcatBase(staging);
      return true;
    } catch {
      return false;
    }
  }

  return {
    completion,
    retryCleanup,
    stop: requestStop,
    probe: async (
      port: number,
      signal: AbortSignal,
    ): Promise<TomcatWarProbe> => {
      if (!staging) return { kind: "unavailable" };
      const nonce = randomUUID();
      const receipt = join(staging, "probes", nonce);
      try {
        return await probeTomcatEndpoint(
          port,
          `${launch.requestKey}.${nonce}`,
          async () => (await lstat(receipt)).isFile(),
          signal,
        );
      } finally {
        await rm(receipt, { force: true }).catch(() => {});
      }
    },
  };
}
