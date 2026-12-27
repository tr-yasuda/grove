import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Store } from "../../store.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import { pathIsWithin, runJfr, trustedJava } from "./process.ts";
import type { JfrResult } from "./profile.ts";
import { copyRecording } from "./snapshot.ts";

const JFR_ANALYSIS_TIMEOUT_MS = 30_000;
const isRecording = (path: string) => /\.jfr$/i.test(path);

type Analysis = {
  sessionId: string;
  requestId: string;
  controller: AbortController;
  result: Promise<JfrResult>;
};

export class JfrInspections {
  private active?: Analysis;
  private closing = false;
  private readonly store: Store;
  private readonly chooseRecording?: () => Promise<string | undefined>;

  constructor(
    store: Store,
    chooseRecording?: () => Promise<string | undefined>,
  ) {
    this.store = store;
    this.chooseRecording = chooseRecording;
  }

  readonly api = {
    analyzeJfr: (sessionId: string, path: string, requestId: string) =>
      isRecording(path)
        ? this.start(sessionId, requestId, path)
        : Promise.resolve({ kind: "changed" } as const),
    chooseJfr: (sessionId: string, requestId: string) =>
      this.start(sessionId, requestId),
    cancelJfrAnalysis: (sessionId: string, requestId: string) => {
      const analysis = this.active;
      if (analysis?.sessionId === sessionId && analysis.requestId === requestId)
        analysis.controller.abort();
    },
  };

  private start(
    sessionId: string,
    requestId: string,
    worktreePath?: string,
  ): Promise<JfrResult> {
    if (this.closing) return Promise.resolve({ kind: "cancelled" });
    if (this.active) return Promise.resolve({ kind: "busy" });
    const controller = new AbortController();
    const result = this.inspect(sessionId, worktreePath, controller.signal)
      .catch((): JfrResult => ({ kind: "failed" }))
      .then((result): JfrResult =>
        controller.signal.aborted ? { kind: "cancelled" } : result,
      )
      .finally(() => {
        this.active = undefined;
      });
    this.active = { sessionId, requestId, controller, result };
    return result;
  }

  private async inspect(
    sessionId: string,
    worktreePath: string | undefined,
    cancelled: AbortSignal,
  ): Promise<JfrResult> {
    const { cwd, repo } = this.store.get(sessionId);
    const selected = worktreePath ? undefined : await this.chooseRecording?.();
    cancelled.throwIfAborted();
    if (!worktreePath && !selected) return { kind: "cancelled" };
    if (selected && (!isAbsolute(selected) || !isRecording(selected)))
      return { kind: "changed" };

    const deadline = AbortSignal.timeout(JFR_ANALYSIS_TIMEOUT_MS);
    const signal = AbortSignal.any([cancelled, deadline]);
    let directory: string | undefined;
    let cancelWait = () => {};
    const cancelledWhileQueued = new Promise<{ kind: "cancelled" }>(
      (resolve) => {
        cancelWait = () => resolve({ kind: "cancelled" });
      },
    );
    async function ownedWorktree() {
      return assertOwner(
        cwd,
        repo,
        sessionId.slice(0, 8),
        "session",
        signal,
      ).then(
        () => true,
        () => false,
      );
    }
    const prepareSnapshot = async (root: string, path: string) => {
      const checkouts = this.store
        .list()
        .flatMap(({ repo, cwd }) => [repo, dirname(cwd)]);
      const executable = await trustedJava(checkouts);
      if (!executable) return { kind: "jdkUnavailable" } as const;
      signal.throwIfAborted();
      const temporaryRoot = await realpath(tmpdir());
      if (checkouts.some((checkout) => pathIsWithin(checkout, temporaryRoot)))
        return { kind: "failed" } as const;
      directory = await mkdtemp(join(temporaryRoot, "grove-jfr-"));
      const copied = await copyRecording(
        root,
        path,
        join(directory, "recording.jfr"),
        signal,
      );
      return copied.kind === "copied"
        ? ({
            kind: "ready",
            executable,
            directory,
            descriptor: copied.descriptor,
          } as const)
        : copied;
    };

    try {
      let snapshot:
        | Awaited<ReturnType<typeof prepareSnapshot>>
        | {
            kind: "cancelled";
          };
      if (selected) {
        // Only the main process's native picker can supply an external path.
        const parent = await realpath(dirname(selected)).catch(() => undefined);
        if (!parent) return { kind: "changed" };
        snapshot = await prepareSnapshot(parent, basename(selected));
      } else if (worktreePath) {
        signal.addEventListener("abort", cancelWait, { once: true });
        const queuedSnapshot = withWorktreeLock(cwd, async () => {
          // A cancelled queue entry can still be called after shutdown.
          signal.removeEventListener("abort", cancelWait);
          signal.throwIfAborted();
          if (!(await ownedWorktree())) return { kind: "changed" } as const;
          return prepareSnapshot(cwd, worktreePath);
        });
        snapshot = await Promise.race([queuedSnapshot, cancelledWhileQueued]);
      } else {
        return { kind: "cancelled" };
      }
      if (snapshot.kind !== "ready")
        return deadline.aborted ? { kind: "timeout" } : snapshot;
      try {
        const result = await runJfr(
          snapshot.executable,
          snapshot.directory,
          snapshot.descriptor.fd,
          signal,
        );
        if (deadline.aborted) return { kind: "timeout" };
        return result.kind === "analyzed" && selected
          ? { ...result, recordingName: basename(selected) }
          : result;
      } finally {
        await snapshot.descriptor.close();
      }
    } catch (error) {
      if (deadline.aborted) return { kind: "timeout" };
      throw error;
    } finally {
      signal.removeEventListener("abort", cancelWait);
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }

  cancel() {
    this.active?.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancel();
    await this.active?.result;
  }
}
