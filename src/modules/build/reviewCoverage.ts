import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session, Store } from "../../store.ts";
import { withSnapshot } from "../git/checkpoint.ts";
import { checked, readCheckedBytes, sameVersion } from "../git/files.ts";
import { EditorFileTooLargeError, text } from "../git/validation.ts";
import { LocalJob } from "./LocalJob.ts";
import { buildModuleVersion } from "./moduleTarget.ts";
import {
  installedVitestCoverage,
  sameVitestCoverageInstallation,
} from "./vitestCoverageInstallation.ts";

type CoverageFailure =
  | "busy"
  | "stale"
  | "unavailable"
  | "unsupportedVersion"
  | "cancelled"
  | "testFailed"
  | "worktreeUnreadable"
  | "temporary"
  | "reportMissing"
  | "reportTooLarge";
type CoverageResult =
  | { kind: CoverageFailure }
  | {
      kind: "measured";
      path: string;
      absolutePath: string;
      report: string;
    };
type Measurement = {
  nonce: string;
  job: LocalJob;
  stop: AbortController;
  result: Promise<CoverageResult>;
};

export class ReviewCoverage {
  private readonly measurements = new Map<string, Measurement>();
  private closing = false;
  private readonly store: Store;
  private readonly sessionBusy: (id: string) => boolean;

  constructor(store: Store, sessionBusy: (id: string) => boolean) {
    this.store = store;
    this.sessionBusy = sessionBusy;
  }

  get active() {
    return this.measurements.size > 0;
  }

  busy(id: string) {
    return this.measurements.has(id);
  }

  cancelAll() {
    for (const [id, { nonce }] of this.measurements)
      this.api.cancelReviewCoverage(id, nonce);
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.measurements.values()].map(({ result }) => result),
    );
  }

  private async measure(
    session: Session,
    path: string,
    target: string,
    displayedSourceVersion: string,
    job: LocalJob,
    signal: AbortSignal,
  ): Promise<CoverageResult> {
    const temporary = await realpath(tmpdir())
      .then((directory) => mkdtemp(join(directory, "grove-vitest-coverage-")))
      .catch(() => undefined);
    if (!temporary) return { kind: "temporary" };

    const result = await this.measureInDirectory(
      session,
      path,
      target,
      displayedSourceVersion,
      job,
      signal,
      temporary,
    ).catch((): CoverageResult => ({
      kind: signal.aborted ? "cancelled" : "worktreeUnreadable",
    }));
    try {
      await rm(temporary, { recursive: true, force: true });
    } catch {
      return { kind: "temporary" };
    }
    return signal.aborted ? { kind: "cancelled" } : result;
  }

  private async measureInDirectory(
    { cwd, repo }: Session,
    path: string,
    target: string,
    displayedSourceVersion: string,
    job: LocalJob,
    signal: AbortSignal,
    temporary: string,
  ): Promise<CoverageResult> {
    const checkout = buildModuleVersion(cwd);
    const assertRunning = async () => signal.throwIfAborted();
    const start = await withSnapshot(
      cwd,
      repo,
      async (before) => {
        if (signal.aborted) return { kind: "cancelled" } as const;
        if (
          !checkout ||
          before !== target ||
          buildModuleVersion(cwd) !== checkout
        )
          return { kind: "stale" } as const;

        const source = await checked(cwd, path);
        const content = text(await readCheckedBytes(source)).replaceAll(
          "\r\n",
          "\n",
        );
        const sourceVersion = createHash("sha256")
          .update(content)
          .digest("hex");
        if (sourceVersion !== displayedSourceVersion)
          return { kind: "stale" } as const;

        const vitest = await installedVitestCoverage(cwd);
        if (vitest.kind !== "ready") return vitest;
        if (signal.aborted) return { kind: "cancelled" } as const;
        const completion = job
          .startPreparedJob(
            {
              command: "vitest run --coverage",
              exe: process.execPath,
              args: [
                vitest.launcher,
                "run",
                "--root",
                cwd,
                "--passWithNoTests=false",
                "--update=none",
                "--coverage.enabled",
                "--coverage.provider",
                "v8",
                "--coverage.reporter",
                "lcovonly",
                "--coverage.reportsDirectory",
                join(temporary, "report"),
                "--coverage.allowExternal=false",
                "--coverage.reportOnFailure=false",
                "--coverage.thresholds.autoUpdate=false",
              ],
              env: { ELECTRON_RUN_AS_NODE: "1" },
            },
            () => {
              if (
                buildModuleVersion(cwd) !== checkout ||
                !sameVitestCoverageInstallation(cwd, vitest.identity)
              )
                throw Error("作業ツリーまたは Vitest が変更されました。");
              return undefined;
            },
          )
          .then(
            () => true,
            () => false,
          );
        return { kind: "started", source, completion } as const;
      },
      assertRunning,
    );
    if (start.kind !== "started") return start;
    const succeeded = await start.completion;
    if (signal.aborted) return { kind: "cancelled" };
    if (!succeeded) return { kind: "testFailed" };

    let report: string;
    try {
      report = text(
        await readCheckedBytes(await checked(temporary, "report/lcov.info")),
      );
    } catch (error) {
      return {
        kind:
          error instanceof EditorFileTooLargeError
            ? "reportTooLarge"
            : "reportMissing",
      };
    }
    return await withSnapshot(
      cwd,
      repo,
      async (after) => {
        if (signal.aborted) return { kind: "cancelled" };
        if (
          after !== target ||
          buildModuleVersion(cwd) !== checkout ||
          !sameVersion((await checked(cwd, path)).stat, start.source.stat)
        )
          return { kind: "stale" };
        return {
          kind: "measured",
          path,
          absolutePath: start.source.file,
          report,
        };
      },
      assertRunning,
    );
  }

  readonly api = {
    measureReviewCoverage: (
      id: string,
      path: string,
      target: string,
      displayedSourceVersion: string,
      nonce: string,
    ): Promise<CoverageResult> => {
      const session = this.store.get(id);
      if (
        session.archived ||
        this.closing ||
        this.sessionBusy(id) ||
        this.busy(id)
      )
        return Promise.resolve({ kind: "busy" });

      const job = new LocalJob(session.cwd, "vitest-coverage", () => {});
      const stop = new AbortController();
      const result = this.measure(
        session,
        path,
        target,
        displayedSourceVersion,
        job,
        stop.signal,
      ).finally(() => this.measurements.delete(id));
      this.measurements.set(id, { nonce, job, stop, result });
      return result;
    },
    cancelReviewCoverage: (id: string, nonce: string) => {
      const measurement = this.measurements.get(id);
      if (measurement?.nonce !== nonce) return;
      measurement.stop.abort();
      measurement.job.interrupt();
    },
  };
}
