import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Store } from "../../store.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  advanceQuarkusDev,
  type QuarkusDevApproval,
  type QuarkusDevFailure,
  type QuarkusDevStatus,
} from "./contract.ts";
import {
  createQuarkusHome,
  removeQuarkusHome,
  type QuarkusHome,
} from "./home.ts";
import { appendQuarkusLog, startQuarkusProcess } from "./process.ts";
import {
  quarkusDevArgs,
  quarkusDevTarget,
  QuarkusDevTargetError,
  type QuarkusDevTarget,
} from "./target.ts";

type Approval = {
  token: string;
  repository: string;
  target: QuarkusDevTarget;
  mavenRepository: string;
  args: string[];
};

type Run = {
  state: QuarkusDevStatus;
  preparing?: boolean;
  home?: QuarkusHome;
  process?: ReturnType<typeof startQuarkusProcess>;
  completion?: Promise<void>;
};

export class QuarkusDevRuns {
  private readonly store: Store;
  private readonly cache: string;
  private readonly requests = new Map<string, { approval?: Approval }>();
  private readonly runs = new Map<string, Run>();
  private closing = false;

  constructor(store: Store, cache: string) {
    this.store = store;
    this.cache = cache;
  }

  busy(id: string) {
    const run = this.runs.get(id);
    return run !== undefined && run.state.phase !== "stopped";
  }

  get active() {
    return Array.from(this.runs.keys()).some((id) => this.busy(id));
  }

  get hasUnconfirmedExit() {
    return Array.from(this.runs.values()).some(
      ({ state }) => state.error === "cleanup",
    );
  }

  async retryUnconfirmedExit() {
    await Promise.all(
      Array.from(this.runs.values(), (run) =>
        run.state.error === "cleanup" ? this.stop(run) : undefined,
      ),
    );
  }

  forgetApproval(id: string) {
    this.requests.delete(id);
  }

  resetRequests() {
    this.requests.clear();
    for (const run of this.runs.values()) {
      const next = advanceQuarkusDev(run.state.phase, "reset", true, true);
      if (next !== run.state.phase) void this.stop(run);
    }
  }

  async shutdown() {
    this.closing = true;
    this.requests.clear();
    await Promise.all(Array.from(this.runs.values(), (run) => this.stop(run)));
  }

  private async stop(run: Run) {
    if (run.state.phase === "stopped") return;
    run.state.phase = advanceQuarkusDev(run.state.phase, "stop", true, true);
    if (!run.preparing && !run.process && !run.home) {
      this.markStopped(run);
      return;
    }
    if (run.state.error === "cleanup") {
      delete run.state.error;
      run.completion = this.cleanup(run);
    } else {
      run.process?.stop();
    }
    await run.completion;
  }

  private markStopped(run: Run, error?: QuarkusDevFailure) {
    run.state.phase = advanceQuarkusDev(run.state.phase, "clean", true, true);
    run.state.error = error;
    delete run.process;
    delete run.home;
  }

  private async cleanup(run: Run, failure?: QuarkusDevFailure) {
    if (
      (await run.process?.confirmExit()) === false ||
      (run.home && !(await removeQuarkusHome(run.home)))
    ) {
      run.state.phase = advanceQuarkusDev(run.state.phase, "stop", true, false);
      run.state.error = "cleanup";
      return;
    }
    this.markStopped(run, failure);
  }

  private async launch(id: string, run: Run, approval: Approval) {
    const { target, repository, mavenRepository, args } = approval;
    let failure: QuarkusDevFailure | undefined;
    const starting = () =>
      this.runs.get(id) === run && run.state.phase === "starting";
    try {
      await withWorktreeLock(target.cwd, async () => {
        if (!starting()) return;
        const session = this.store.get(id);
        if (
          session.archived ||
          session.cwd !== target.cwd ||
          session.repo !== repository
        )
          throw new QuarkusDevTargetError("changed");
        run.preparing = true;
        await mkdir(mavenRepository, { recursive: true, mode: 0o700 });
        if (!starting()) return;
        run.home = await createQuarkusHome();
        if (!starting()) return;
        let markSpawned = () => {};
        const spawned = new Promise<void>((resolve) => {
          markSpawned = resolve;
        });
        run.process = startQuarkusProcess(
          { target, repository, home: run.home, mavenRepository, args },
          {
            spawned: () => {
              run.state.phase = advanceQuarkusDev(
                run.state.phase,
                "spawn",
                starting(),
                true,
              );
              markSpawned();
            },
            log: (chunk) => {
              const result = appendQuarkusLog(run.state.log, chunk);
              run.state.log = result.log;
              run.state.clipped ||= result.clipped;
            },
          },
        );
        await Promise.race([spawned, run.process.completion]);
      });
      if (run.process) {
        const result = await run.process.completion;
        if (run.state.phase !== "stopping") run.state.exit = result.exit;
        failure = run.state.phase === "stopping" ? undefined : result.error;
      }
    } catch (error) {
      failure = error instanceof QuarkusDevTargetError ? error.kind : "launch";
    }
    delete run.preparing;
    if (run.state.phase !== "stopped") await this.cleanup(run, failure);
  }

  readonly api = {
    prepareQuarkusDev: async (
      id: string,
    ): Promise<QuarkusDevApproval | { kind: QuarkusDevFailure }> => {
      const initial = this.store.get(id);
      if (this.closing || initial.archived) return { kind: "changed" };
      if (this.busy(id)) return { kind: "busy" };
      const request: { approval?: Approval } = {};
      this.requests.set(id, request);
      const current = () => this.requests.get(id) === request;
      try {
        return await withWorktreeLock(initial.cwd, async () => {
          if (!current()) return { kind: "changed" };
          await assertOwner(initial.cwd, initial.repo);
          const target = await quarkusDevTarget(initial.cwd);
          const session = this.store.get(id);
          if (
            !current() ||
            session.archived ||
            session.cwd !== initial.cwd ||
            session.repo !== initial.repo
          )
            return { kind: "changed" };
          const token = randomUUID();
          const cacheKey = createHash("sha256").update(id).digest("hex");
          const mavenRepository = join(this.cache, cacheKey, "repository");
          const args = quarkusDevArgs(target.cwd, mavenRepository);
          request.approval = {
            token,
            repository: initial.repo,
            target,
            mavenRepository,
            args,
          };
          return {
            kind: "ready",
            token,
            cwd: target.cwd,
            executable: target.launcher.executable,
            args: [...args],
            java: target.java.executable,
            javaVersion: target.java.version,
            inputs: target.inputs.map(({ path }) => path),
          };
        });
      } catch (error) {
        return {
          kind: error instanceof QuarkusDevTargetError ? error.kind : "changed",
        };
      } finally {
        if (!request.approval && current()) this.forgetApproval(id);
      }
    },
    cancelQuarkusDev: (id: string, token: string) => {
      if (this.requests.get(id)?.approval?.token === token)
        this.forgetApproval(id);
    },
    startQuarkusDev: (id: string, token: string) => {
      const approval = this.requests.get(id)?.approval;
      if (this.closing || !approval || approval.token !== token)
        return { kind: "changed" } as const;
      this.forgetApproval(id);
      if (this.busy(id)) return { kind: "busy" } as const;
      const run: Run = {
        state: {
          id: randomUUID(),
          phase: advanceQuarkusDev("stopped", "reserve", true, true),
          log: "",
          clipped: false,
        },
      };
      this.runs.set(id, run);
      run.completion = this.launch(id, run, approval);
      return { kind: "started", id: run.state.id } as const;
    },
    quarkusDevStatus: (id: string) => {
      const run = this.runs.get(id);
      return run && { ...run.state };
    },
    stopQuarkusDev: async (id: string, runId: string) => {
      const run = this.runs.get(id);
      if (run?.state.id === runId) await this.stop(run);
    },
  };
}
