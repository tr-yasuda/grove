import type { ScreenshotOutcome } from "../build/comparisonScreenshot.ts";
import type { JobEvidence } from "../build/jobResult.ts";
import type {
  Store,
  BufferedOutput,
  TestCheckpointRef,
  TurnError,
} from "../../store.ts";
import { logSessionFailure } from "../../platform/logger.ts";

type Outcome = {
  state: "completed" | "failed" | "interrupted";
  reviewIds: string[];
  error?: TurnError;
  bufferedOutput?: BufferedOutput;
  jobEvidence?: JobEvidence;
  screenshot?: ScreenshotOutcome;
};
type WriteKind = "result" | "checkpoint";
type PendingWrites = Partial<Record<WriteKind, () => void>>;

// A provider receipt and a Git tree are produced at different times. Each
// retry must reference the original result and never contact the agent or Git.
export class TurnPersistence {
  private readonly store: Pick<Store, "finish" | "point">;
  private readonly reportFailure: typeof logSessionFailure;
  private readonly pending = new Map<string, PendingWrites>();

  constructor(
    store: Pick<Store, "finish" | "point">,
    reportFailure = logSessionFailure,
  ) {
    this.store = store;
    this.reportFailure = reportFailure;
  }
  get hasPending() {
    return this.pending.size > 0;
  }
  hasPendingFor(sessionId: string) {
    return this.pending.has(sessionId);
  }
  hasUncommittedResult(sessionId: string) {
    return !!this.pending.get(sessionId)?.result;
  }
  private attempt(sessionId: string, kind: WriteKind, commit: () => void) {
    try {
      commit();
    } catch (error) {
      this.pending.set(sessionId, {
        ...this.pending.get(sessionId),
        [kind]: commit,
      });
      this.reportFailure(sessionId, error);
    }
  }
  settle(
    sessionId: string,
    {
      state,
      reviewIds,
      error,
      bufferedOutput,
      jobEvidence,
      screenshot,
    }: Outcome,
  ) {
    this.attempt(sessionId, "result", () =>
      this.store.finish(
        sessionId,
        state,
        reviewIds,
        error,
        bufferedOutput,
        jobEvidence,
        screenshot,
      ),
    );
  }
  checkpoint(
    sessionId: string,
    revision: string,
    time = Date.now(),
    testRun?: TestCheckpointRef,
  ) {
    this.attempt(sessionId, "checkpoint", () => {
      if (testRun)
        this.store.point(sessionId, revision, "After", time, testRun);
      else this.store.point(sessionId, revision, "After", time);
    });
  }
  retry(sessionId: string) {
    const writes = this.pending.get(sessionId);
    if (!writes) throw Error("保存を再試行できません。");
    // Do not let an unavailable checkpoint block a confirmed delivery or
    // repeat an already committed write on the next retry.
    const failures: unknown[] = [];
    for (const kind of ["result", "checkpoint"] as const) {
      const commit = writes[kind];
      if (!commit) continue;
      try {
        commit();
        delete writes[kind];
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures.at(-1);
    this.pending.delete(sessionId);
  }
  retryAll() {
    const failures: unknown[] = [];
    for (const sessionId of this.pending.keys()) {
      try {
        this.retry(sessionId);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
  }
}
