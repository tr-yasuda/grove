import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Store } from "../../store.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  advanceNodeRun,
  nodeRunOptions,
  profileOnClose,
  type NodeDebugMove,
  type NodeRunEvent,
  type NodeRunFailure,
  type NodeRunOptions,
  type NodeRunPreview,
  type NodeRunState,
} from "./contract.ts";
import { appendNodeOutput, spawnNodeScript } from "./process.ts";
import { readNodeCpuProfile, type NodeCpuWorktree } from "./cpuProfile.ts";
import {
  AmbiguousNodeLines,
  nodeRuntime,
  nodeSourceStillPresent,
  verifiedNodeSource,
  worktreeIdentity,
} from "./target.ts";

type Approval = {
  preview: NodeRunPreview;
  options: NodeRunOptions;
  rootIdentity: string;
  runtimeVersion: string;
};
type Run = {
  session: string;
  state: NodeRunState;
  process?: ReturnType<typeof spawnNodeScript>;
  completion?: Promise<void>;
};

export class NodeRuns {
  private readonly store: Store;
  private readonly hasOtherExecution: (id: string) => boolean;
  private readonly approvals = new Map<string, Approval>();
  private readonly runs = new Map<string, Run>();
  private rendererGeneration = 0;
  private closing = false;

  constructor(store: Store, hasOtherExecution: (id: string) => boolean) {
    this.store = store;
    this.hasOtherExecution = hasOtherExecution;
  }

  busy(id: string) {
    const run = this.runs.get(id);
    return !!run && run.state.phase !== "finished";
  }

  get active() {
    return [...this.runs.keys()].some((id) => this.busy(id));
  }

  forgetApproval(id: string) {
    this.approvals.delete(id);
  }

  private advance(
    run: Run,
    event: NodeRunEvent,
    changes?: Partial<NodeRunState>,
    pauseMatches = true,
  ) {
    const current = this.runs.get(run.session) === run;
    const phase = advanceNodeRun(run.state.phase, current, pauseMatches, event);
    if (current) {
      run.state = { ...run.state, ...changes, phase };
      if (phase !== "paused") delete run.state.pause;
    }
    return phase;
  }

  private stop(run: Run) {
    if (run.state.phase === "finished") return;
    if (run.state.phase === "stopping") {
      if (run.state.mode === "cpu")
        this.advance(run, "stop", { cpuProfileDiscardRequested: true });
      return;
    }
    this.advance(run, "stop", { stopped: true });
    run.process?.stop();
  }

  private async cpuWorktree(
    id: string,
    { preview, options, rootIdentity }: Approval,
    repository: string,
  ): Promise<NodeCpuWorktree | undefined> {
    try {
      await assertOwner(preview.cwd, repository);
      const session = this.store.get(id);
      if (
        session.archived ||
        resolve(session.cwd) !== preview.cwd ||
        worktreeIdentity(preview.cwd) !== rootIdentity
      )
        return;
      return {
        session: id,
        cwd: preview.cwd,
        entry: { path: preview.path, version: options.version },
      };
    } catch {
      return;
    }
  }

  private async launch(run: Run, approval: Approval, repository: string) {
    const { preview, options, rootIdentity, runtimeVersion } = approval;
    let failure: NodeRunFailure | undefined;
    try {
      await withWorktreeLock(preview.cwd, async () => {
        if (run.state.phase !== "starting") return;
        await assertOwner(preview.cwd, repository);
        const source = await verifiedNodeSource(
          preview.cwd,
          preview.path,
          options.version,
          preview.mode === "debug",
        );
        if (run.state.phase !== "starting") return;
        const runtime = nodeRuntime();
        const session = this.store.get(run.session);
        if (
          session.archived ||
          resolve(session.cwd) !== preview.cwd ||
          worktreeIdentity(preview.cwd) !== rootIdentity ||
          runtime?.executable !== preview.executable ||
          runtime.version !== runtimeVersion ||
          !nodeSourceStillPresent(source)
        ) {
          failure = "changed";
          return;
        }
        run.process = spawnNodeScript({
          cwd: preview.cwd,
          executable: preview.executable,
          source: source.file,
          args: preview.args,
          profileCpu: preview.mode === "cpu",
          debug:
            preview.mode === "debug"
              ? {
                  session: run.session,
                  path: preview.path,
                  version: options.version,
                  pauseOnExceptions: preview.pauseOnExceptions,
                  breakpoints: [...new Set(preview.breakpoints)].sort(
                    (a, b) => a - b,
                  ),
                  paused: (pause, breakpoints) =>
                    this.advance(run, "pause", { pause, breakpoints }),
                  resumed: () => this.advance(run, "resume"),
                }
              : undefined,
          output: (stream, chunk) => {
            if (this.runs.get(run.session) !== run) return;
            const { tail, clipped } = appendNodeOutput(
              run.state[stream],
              chunk,
            );
            run.state = {
              ...run.state,
              [stream]: tail,
              clipped: run.state.clipped || clipped,
            };
          },
          onStart: () => {
            if (preview.mode !== "debug") this.advance(run, "ready");
          },
          onError: (error) => {
            failure ??= error;
            this.advance(run, "stop");
          },
          onExit: () => this.advance(run, "stop"),
        });
      });
    } catch (error) {
      failure =
        error instanceof AmbiguousNodeLines ? "lineSeparators" : "changed";
    }
    const result = await run.process?.completion;
    run.process = undefined;
    const data = result?.profileData;
    const acceptsProfile = () =>
      !run.state.stopped &&
      !run.state.cpuProfileDiscardRequested &&
      this.runs.get(run.session) === run;
    const profile =
      data && !result?.exitSignal && !failure && acceptsProfile()
        ? await withWorktreeLock(preview.cwd, async () => {
            if (!acceptsProfile()) return;
            const worktree = await this.cpuWorktree(
              run.session,
              approval,
              repository,
            );
            if (acceptsProfile()) return readNodeCpuProfile(data, worktree);
          })
        : undefined;
    const disposition = profileOnClose(
      preview.mode,
      this.runs.get(run.session) === run,
      Boolean(run.state.stopped || run.state.cpuProfileDiscardRequested),
      Boolean(result?.exitSignal),
      Boolean(profile),
    );
    this.advance(run, "stop", {
      exitCode: result?.exitCode,
      exitSignal: result?.exitSignal,
      ...(failure && !run.state.stopped && { error: failure }),
    });
    this.advance(run, "close", {
      cpuProfileDiscardRequested: undefined,
      cpuProfile:
        disposition === "ready"
          ? profile
          : disposition === "none"
            ? undefined
            : { kind: disposition },
    });
  }

  private async inspectPaused<T>(
    id: string,
    runId: string,
    pauseId: string,
    read: (
      process: ReturnType<typeof spawnNodeScript>,
    ) => Promise<T> | undefined,
  ): Promise<T | undefined> {
    const run = this.runs.get(id);
    if (
      !run?.process ||
      run.state.id !== runId ||
      run.state.pause?.id !== pauseId
    )
      return;
    const current = () =>
      this.runs.get(id) === run && run.state.pause?.id === pauseId;
    try {
      const result = await read(run.process);
      if (current()) return result;
    } catch (error) {
      if (current()) throw error;
    }
  }

  readonly api = {
    prepareNodeRun: async (
      id: string,
      path: string,
      options: NodeRunOptions,
    ): Promise<NodeRunPreview | { kind: NodeRunFailure }> => {
      const parsed = nodeRunOptions.safeParse(options);
      if (!parsed.success) return { kind: "changed" };
      const session = this.store.get(id);
      if (this.closing || session.archived) return { kind: "changed" };
      if (this.hasOtherExecution(id) || this.busy(id)) return { kind: "busy" };
      this.forgetApproval(id);
      const generation = this.rendererGeneration;
      const cwd = resolve(session.cwd);
      return withWorktreeLock(cwd, async () => {
        try {
          await assertOwner(cwd, session.repo);
          const rootIdentity = worktreeIdentity(cwd);
          await verifiedNodeSource(
            cwd,
            path,
            parsed.data.version,
            parsed.data.mode === "debug",
          );
          if (
            this.closing ||
            generation !== this.rendererGeneration ||
            this.store.get(id).archived
          )
            return { kind: "changed" };
          if (this.hasOtherExecution(id) || this.busy(id))
            return { kind: "busy" };
          const runtime = nodeRuntime();
          if (!runtime) return { kind: "unavailable" };
          const { mode, args, breakpoints, pauseOnExceptions } = parsed.data;
          const preview: NodeRunPreview = {
            kind: "ready",
            token: randomUUID(),
            mode,
            args,
            breakpoints,
            pauseOnExceptions,
            cwd,
            path,
            executable: runtime.executable,
          };
          this.approvals.set(id, {
            preview,
            options: parsed.data,
            rootIdentity,
            runtimeVersion: runtime.version,
          });
          return preview;
        } catch (error) {
          return {
            kind:
              error instanceof AmbiguousNodeLines
                ? "lineSeparators"
                : "changed",
          };
        }
      });
    },
    cancelNodeRunPreview: (id: string, token: string) => {
      if (this.approvals.get(id)?.preview.token === token)
        this.forgetApproval(id);
    },
    startNodeRun: (
      id: string,
      token: string,
    ): { kind: "started"; id: string } | { kind: NodeRunFailure } => {
      const approval = this.approvals.get(id);
      const session = this.store.get(id);
      if (
        this.closing ||
        session.archived ||
        approval?.preview.token !== token ||
        approval.preview.cwd !== resolve(session.cwd)
      )
        return { kind: "changed" };
      this.forgetApproval(id);
      if (this.hasOtherExecution(id) || this.busy(id)) return { kind: "busy" };
      const run: Run = {
        session: id,
        state: {
          id: randomUUID(),
          path: approval.preview.path,
          mode: approval.preview.mode,
          phase: "starting",
          stdout: "",
          stderr: "",
          clipped: false,
        },
      };
      this.runs.set(id, run);
      run.completion = this.launch(run, approval, session.repo);
      return { kind: "started", id: run.state.id };
    },
    nodeRunState: (id: string) => this.runs.get(id)?.state,
    moveNodeRun: async (
      id: string,
      runId: string,
      pauseId: string,
      action: NodeDebugMove,
    ) => {
      const run = this.runs.get(id);
      if (run?.state.id !== runId || run.state.phase !== "paused") return false;
      if (
        this.advance(
          run,
          "move",
          undefined,
          run.state.pause?.id === pauseId,
        ) !== "moving"
      )
        return false;
      return (await run.process?.move(pauseId, action)) ?? false;
    },
    inspectNodeFrame: (
      id: string,
      runId: string,
      pauseId: string,
      frame: number,
    ) =>
      this.inspectPaused(id, runId, pauseId, (process) =>
        process.inspect(pauseId, frame),
      ),
    inspectNodeValue: (
      id: string,
      runId: string,
      pauseId: string,
      frame: number,
      handle: string,
    ) =>
      this.inspectPaused(id, runId, pauseId, (process) =>
        process.expand(pauseId, frame, handle),
      ),
    stopNodeRun: (id: string, runId: string) => {
      const run = this.runs.get(id);
      if (run?.state.id === runId) this.stop(run);
    },
  };

  cancelAll() {
    this.rendererGeneration++;
    this.approvals.clear();
    for (const run of this.runs.values()) this.stop(run);
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.runs.values()].map(({ completion }) => completion),
    );
  }
}
