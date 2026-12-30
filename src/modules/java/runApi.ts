import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  gradleDebugQuery,
  type GradleDebugQuery,
} from "./gradleDebugContract.ts";
import { readGradleDebugTarget } from "./gradleDebugTarget.ts";
import { rm } from "node:fs/promises";
import { withSnapshot } from "../../git.ts";
import type { Store } from "../../store.ts";
import type { RunningProgramDetails } from "../runningPrograms/summary.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  advanceJavaRun,
  javaRunOptions,
  mayInspectJavaValue,
  type JavaValueInspection,
  type JavaValueView,
  type JavaEvent,
  type JavaMove,
  type JavaRunFailure,
  type JavaRunOptions,
  type JavaRunPreview,
  type JavaRunState,
} from "./runContract.ts";
import {
  appendJavaOutput,
  spawnJavaRun,
  stageJavaSource,
} from "./runProcess.ts";
import {
  javaRuntime,
  javaSourceStillPresent,
  javaWorktreeIdentity,
  readJavaRunSource,
} from "./runTarget.ts";

type JavaApproval = {
  preview: JavaRunPreview;
  repository: string;
  worktreeIdentity: string;
  runtimeIdentity: string;
  gradle?: {
    query: GradleDebugQuery;
    buildRoot: string;
    moduleVersion: string;
    tree: string;
  };
};
type JavaRun = {
  session: string;
  state: JavaRunState;
  process?: ReturnType<typeof spawnJavaRun>;
  completion?: Promise<void>;
  retryCleanup?: () => Promise<void>;
};

export class JavaRuns {
  private readonly requests = new Map<
    string,
    { key: string; approval?: JavaApproval }
  >();
  private readonly runs = new Map<string, JavaRun>();
  private closing = false;

  private readonly store: Store;
  private readonly blocked: (session: string) => boolean;

  constructor(store: Store, blocked: (session: string) => boolean) {
    this.store = store;
    this.blocked = blocked;
  }

  busy(session: string) {
    const run = this.runs.get(session);
    return !!run && run.state.phase !== "finished";
  }

  get active() {
    return [...this.runs.keys()].some((session) => this.busy(session));
  }

  get unconfirmedExit() {
    return [...this.runs.values()].some((run) => run.state.error === "cleanup");
  }

  async retryUnconfirmedExit() {
    for (const run of this.runs.values()) this.retryCleanup(run);
    await Promise.all([...this.runs.values()].map((run) => run.completion));
  }

  forgetApproval(session: string) {
    this.requests.delete(session);
  }

  resetRequests() {
    this.requests.clear();
    for (const run of this.runs.values())
      if (run.state.phase === "compiling" || run.state.phase === "connecting")
        this.stop(run);
  }

  async shutdown() {
    this.closing = true;
    this.requests.clear();
    for (const run of this.runs.values()) this.stop(run);
    await Promise.all([...this.runs.values()].map((run) => run.completion));
    await this.retryUnconfirmedExit();
  }

  private advance(run: JavaRun, event: JavaEvent, valid = true) {
    if (this.runs.get(run.session) !== run) return;
    const next = advanceJavaRun(run.state.phase, event, true, valid);
    if (next === "idle" || next === "review") return;
    run.state.phase = next;
    if (next !== "paused") delete run.state.pause;
    if (next !== "running") delete run.state.resuming;
  }

  private stop(run: JavaRun) {
    if (run.state.phase === "finished" || run.state.phase === "stopping")
      return;
    run.state.stopped = true;
    this.advance(run, "stop");
    run.process?.stop();
  }

  private retryCleanup(run: JavaRun) {
    const retry = run.retryCleanup;
    if (!retry) return false;
    run.retryCleanup = undefined;
    delete run.state.error;
    run.completion = retry().finally(() => {
      if (run.state.phase === "stopping") {
        run.state.error = "cleanup";
        run.retryCleanup = retry;
      }
    });
    return true;
  }

  private async verifiedTarget(
    run: JavaRun,
    approval: JavaApproval,
    phase: "compiling" | "connecting",
  ) {
    if (run.state.phase !== phase) return;
    const { preview, repository, gradle } = approval;
    await assertOwner(preview.cwd, repository);
    const source = gradle
      ? await readGradleDebugTarget(preview.cwd, gradle.query)
      : await readJavaRunSource(preview.cwd, preview.path, preview.version);
    const session = this.store.get(run.session);
    if (run.state.phase !== phase) return;
    const sourceMatches =
      source &&
      ("moduleVersion" in source
        ? source.version === preview.version &&
          source.path === preview.path &&
          source.buildRoot === gradle?.buildRoot &&
          source.moduleVersion === gradle?.moduleVersion &&
          source.stillPresent()
        : javaSourceStillPresent(source));
    if (
      session.archived ||
      session.cwd !== preview.cwd ||
      session.repo !== repository ||
      javaWorktreeIdentity(preview.cwd) !== approval.worktreeIdentity ||
      javaRuntime()?.identity !== approval.runtimeIdentity ||
      !sourceMatches
    )
      throw Error("Java の実行対象が変更されました。");
    return {
      fileName: basename(preview.path),
      content: source && "content" in source ? source.content : "",
    };
  }

  private async launch(run: JavaRun, approval: JavaApproval) {
    const { preview, gradle } = approval;
    let staging: string | undefined;
    let released: Promise<void> | undefined;
    let failure: JavaRunFailure | undefined;
    let exitCode: number | undefined;
    let cleaned = true;
    try {
      await withWorktreeLock(preview.cwd, async () => {
        const source = await this.verifiedTarget(run, approval, "compiling");
        if (!source) return;
        try {
          staging = await stageJavaSource(
            source.fileName,
            source.content,
            {
              worktree: preview.cwd,
              repository: approval.repository,
            },
            !!gradle,
          );
        } catch {
          failure = "process";
          return;
        }
        if (!(await this.verifiedTarget(run, approval, "compiling"))) return;
        run.process = spawnJavaRun(
          staging,
          source.fileName,
          preview,
          run.session,
          {
            compiled: () => {
              const release = async (tree?: string) => {
                if (gradle && gradle.tree !== tree)
                  throw Error("Gradle の確認後に作業ツリーが変更されました。");
                if (!(await this.verifiedTarget(run, approval, "compiling")))
                  return;
                if (!run.process?.release())
                  throw Error("Java の起動指示を送れませんでした。");
                this.advance(run, gradle ? "launchGradle" : "compiled");
              };
              released = (
                gradle
                  ? withSnapshot(preview.cwd, approval.repository, release)
                  : withWorktreeLock(preview.cwd, release)
              ).catch(() => {
                failure = "changed";
                this.advance(run, gradle ? "launchGradle" : "compiled", false);
                run.process?.stop();
              });
            },
            attached: () => {
              released = withSnapshot(
                preview.cwd,
                approval.repository,
                async (tree) => {
                  if (run.state.phase !== "connecting") return;
                  if (tree !== gradle?.tree)
                    throw Error(
                      "Gradle の起動中に作業ツリーが変更されました。",
                    );
                  if (!(await this.verifiedTarget(run, approval, "connecting")))
                    return;
                  if (!run.process?.attach())
                    throw Error(
                      "Gradle のテスト JVM に再開指示を送れませんでした。",
                    );
                  this.advance(run, "attachGradle");
                },
              ).catch(() => {
                failure = "changed";
                this.advance(run, "attachGradle", false);
                run.process?.stop();
              });
            },
            output: (stream, chunk) => {
              if (this.runs.get(run.session) !== run || !chunk) return;
              const { tail, clipped } = appendJavaOutput(
                run.state[stream],
                chunk,
              );
              run.state[stream] = tail;
              run.state.clipped ||= clipped;
            },
            bound: (line) => {
              if (this.runs.get(run.session) !== run) return;
              const requested = run.state.breakpoints.find(
                (breakpoint) => breakpoint.line === line,
              );
              if (requested) requested.bound = true;
            },
            paused: (pause) => {
              if (
                this.runs.get(run.session) !== run ||
                run.state.phase !== "running"
              )
                return;
              this.advance(run, pause.exception ? "exceptionPause" : "pause");
              run.state.pause = { id: randomUUID(), ...pause };
            },
            resumed: () => {
              delete run.state.resuming;
            },
            stopping: () => this.advance(run, "stop"),
          },
          gradle?.buildRoot,
        );
      });
      const result = await run.process?.completion;
      await released;
      exitCode = result?.exitCode;
      cleaned = result?.cleaned ?? true;
      failure ??= result?.error;
    } catch {
      failure = "changed";
      run.process?.stop();
      cleaned = (await run.process?.completion)?.cleaned ?? true;
    } finally {
      this.advance(run, "stop");
      if (exitCode !== undefined) run.state.exitCode = exitCode;
      const finish = async () => {
        if (staging) {
          try {
            await rm(staging, { recursive: true, force: true });
          } catch {
            failure ??= "process";
          }
        }
        run.state.error = run.state.stopped ? undefined : failure;
        this.advance(run, "cleaned");
      };
      if (cleaned) await finish();
      else {
        run.state.error = "cleanup";
        run.retryCleanup = async () => {
          if (await run.process?.confirmCleanup()) await finish();
        };
      }
    }
  }

  private async prepare(
    id: string,
    selected:
      | { path: string; options: JavaRunOptions }
      | { query: GradleDebugQuery },
  ): Promise<JavaRunPreview | { kind: JavaRunFailure }> {
    const session = this.store.get(id);
    if (session.archived || this.closing) return { kind: "changed" };
    if (this.busy(id) || this.blocked(id)) return { kind: "busy" };
    const request: { key: string; approval?: JavaApproval } = {
      key: randomUUID(),
    };
    this.requests.set(id, request);
    const review = async (
      tree?: string,
    ): Promise<JavaRunPreview | { kind: JavaRunFailure }> => {
      try {
        await assertOwner(session.cwd, session.repo);
        const worktreeIdentity = javaWorktreeIdentity(session.cwd);
        let selection: JavaRunOptions & Pick<JavaRunPreview, "path" | "gradle">;
        let gradle: JavaApproval["gradle"];
        let stillPresent: () => boolean;
        if ("query" in selected) {
          const target = await readGradleDebugTarget(
            session.cwd,
            selected.query,
          );
          if (!target || !tree) return { kind: "changed" };
          selection = {
            path: target.path,
            version: target.version,
            mode: "debug",
            args: [],
            breakpoints: [selected.query.line],
            gradle: { ...target.preview, execution: randomUUID() },
          };
          gradle = {
            query: selected.query,
            buildRoot: target.buildRoot,
            moduleVersion: target.moduleVersion,
            tree,
          };
          stillPresent = target.stillPresent;
        } else {
          const { options, path } = selected;
          const source = await readJavaRunSource(
            session.cwd,
            path,
            options.version,
          );
          selection = {
            ...options,
            path,
            breakpoints: [...new Set(options.breakpoints)].sort(
              (a, b) => a - b,
            ),
          };
          stillPresent = () => javaSourceStillPresent(source);
        }
        const runtime = javaRuntime();
        if (!runtime) return { kind: "jdk" };
        const latest = this.store.get(id);
        if (
          this.requests.get(id) !== request ||
          this.closing ||
          latest.archived ||
          latest.cwd !== session.cwd ||
          latest.repo !== session.repo ||
          javaWorktreeIdentity(session.cwd) !== worktreeIdentity ||
          !stillPresent()
        )
          return { kind: "changed" };
        if (this.busy(id) || this.blocked(id)) return { kind: "busy" };
        const preview: JavaRunPreview = {
          ...selection,
          approval: request.key,
          executable: runtime.executable,
          jdk: runtime.version,
          cwd: session.cwd,
        };
        request.approval = {
          preview,
          repository: session.repo,
          worktreeIdentity,
          runtimeIdentity: runtime.identity,
          gradle,
        };
        return preview;
      } catch {
        return { kind: "changed" };
      } finally {
        if (!request.approval && this.requests.get(id) === request)
          this.requests.delete(id);
      }
    };
    try {
      return "query" in selected
        ? await withSnapshot(session.cwd, session.repo, review)
        : await withWorktreeLock(session.cwd, review);
    } catch {
      if (this.requests.get(id) === request) this.requests.delete(id);
      return { kind: "changed" };
    }
  }

  runningProgram(id: string): RunningProgramDetails | undefined {
    const run = this.runs.get(id)?.state;
    if (!run || run.phase === "finished") return;
    const { id: executionId, mode, path, phase, gradle } = run;
    return {
      executionId,
      runner: gradle ? "gradle" : "java",
      mode,
      path,
      phase,
      ...(gradle && { gradle: { task: gradle.task, test: gradle.test } }),
    };
  }

  readonly api = {
    prepareJavaRun: async (
      id: string,
      path: string,
      options: JavaRunOptions,
    ) => {
      const parsed = javaRunOptions.safeParse(options);
      if (!parsed.success) return { kind: "changed" } as const;
      return this.prepare(id, { path, options: parsed.data });
    },
    prepareGradleTestDebug: async (id: string, query: GradleDebugQuery) => {
      const parsed = gradleDebugQuery.safeParse(query);
      if (process.platform !== "linux") return { kind: "gradle" } as const;
      if (!parsed.success) return { kind: "changed" } as const;
      return this.prepare(id, { query: parsed.data });
    },
    cancelJavaRunReview: (id: string, approval: string) => {
      if (this.requests.get(id)?.key === approval) this.requests.delete(id);
    },
    startJavaRun: (id: string, approvalId: string) => {
      const approval = this.requests.get(id)?.approval;
      if (!approval || approval.preview.approval !== approvalId) return false;
      this.requests.delete(id);
      const session = this.store.get(id);
      const { path, mode, breakpoints, gradle } = approval.preview;
      if (
        advanceJavaRun(
          "review",
          "approve",
          true,
          !this.closing &&
            !session.archived &&
            !this.busy(id) &&
            !this.blocked(id),
        ) !== "compiling"
      )
        return false;
      const run: JavaRun = {
        session: id,
        state: {
          id: gradle?.execution ?? randomUUID(),
          path,
          mode,
          phase: "compiling",
          stdout: "",
          stderr: "",
          clipped: false,
          breakpoints: breakpoints.map((line) => ({ line, bound: false })),
          ...(gradle && {
            gradle: {
              task: gradle.task,
              test: gradle.className + "." + gradle.method,
            },
          }),
        },
      };
      this.runs.set(id, run);
      run.completion = this.launch(run, approval);
      return true;
    },
    javaRunState: (id: string): JavaRunState | undefined => {
      const state = this.runs.get(id)?.state;
      return state && structuredClone(state);
    },
    inspectJavaRunValue: async (
      id: string,
      execution: string,
      pause: string,
      reference: number,
      offset: number,
      view?: JavaValueView,
    ): Promise<JavaValueInspection> => {
      const run = this.runs.get(id);
      if (
        !run?.process ||
        !mayInspectJavaValue(
          run.state.phase,
          run.state.id === execution,
          run.state.pause?.id === pause,
        )
      )
        return { kind: "stale" };
      const result = await run.process.inspect(reference, offset, view);
      if (
        !mayInspectJavaValue(
          run.state.phase,
          this.runs.get(id) === run,
          run.state.pause?.id === pause,
        )
      )
        return { kind: "stale" };
      return result;
    },
    moveJavaRun: (
      id: string,
      execution: string,
      pause: string,
      action: JavaMove,
    ) => {
      const run = this.runs.get(id);
      if (
        !run ||
        run.state.id !== execution ||
        run.state.phase !== "paused" ||
        run.state.pause?.id !== pause ||
        (run.state.gradle && action !== "continue")
      )
        return false;
      if (!run.process?.move(action)) return false;
      this.advance(run, "move");
      run.state.resuming = true;
      return true;
    },
    stopJavaRun: (id: string, execution: string) => {
      const run = this.runs.get(id);
      if (!run || run.state.id !== execution || run.state.phase === "finished")
        return false;
      if (run.state.phase === "stopping") return this.retryCleanup(run);
      this.stop(run);
      return true;
    },
  };
}
