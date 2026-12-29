import { randomUUID } from "node:crypto";
import type { Store } from "../../store.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import { appendTomcatLog, startTomcatProcess } from "./process.ts";
import {
  tomcatWarTarget,
  TomcatTargetError,
  type TomcatWarTarget,
} from "./target.ts";
import {
  advanceTomcatWar,
  type TomcatWarApproval,
  type TomcatWarFailure,
  type TomcatWarProbe,
  type TomcatWarStatus,
} from "./contract.ts";

type Approval = { token: string; repo: string; target: TomcatWarTarget };
type Run = {
  state: TomcatWarStatus;
  stop: AbortController;
  process?: ReturnType<typeof startTomcatProcess>;
  completion?: Promise<void>;
  retryCleanup?: () => Promise<boolean>;
  port?: number;
  checking?: boolean;
};

export class TomcatWars {
  private readonly approvals = new Map<string, { approval?: Approval }>();
  private readonly runs = new Map<string, Run>();
  private readonly store: Store;
  private closing = false;

  constructor(store: Store) {
    this.store = store;
  }

  busy(session: string) {
    const run = this.runs.get(session);
    return !!run && run.state.phase !== "stopped";
  }

  get active() {
    return [...this.runs.keys()].some((id) => this.busy(id));
  }

  get hasUnconfirmedExit() {
    return [...this.runs.values()].some(
      ({ state }) => state.error === "cleanup",
    );
  }

  async retryUnconfirmedExit() {
    await Promise.all(
      [...this.runs.values()].map((run) => {
        if (run.state.error === "cleanup") return this.stop(run);
      }),
    );
  }

  forgetApproval(session: string) {
    this.approvals.delete(session);
  }

  resetRequests() {
    this.approvals.clear();
    for (const run of this.runs.values()) {
      if (run.state.phase === "starting") void this.stop(run);
    }
  }

  async shutdown() {
    this.closing = true;
    this.approvals.clear();
    await Promise.all([...this.runs.values()].map((run) => this.stop(run)));
  }

  private async stop(run: Run) {
    if (run.state.phase === "stopped") return;
    run.state.phase = advanceTomcatWar(run.state.phase, "stop", true);
    delete run.state.url;
    delete run.state.http;
    run.stop.abort();
    run.process?.stop();
    if (run.state.error === "cleanup" && run.retryCleanup) {
      const retry = run.retryCleanup;
      delete run.retryCleanup;
      run.completion = retry().then((cleaned) => {
        if (cleaned) this.finished(run);
        else run.retryCleanup = retry;
      });
    }
    await run.completion;
  }

  private finished(run: Run, failure?: TomcatWarFailure) {
    run.state.phase = advanceTomcatWar(run.state.phase, "clean", true);
    run.state.error = failure;
    delete run.state.url;
    delete run.state.http;
    delete run.process;
  }

  private async launch(sessionId: string, run: Run, approval: Approval) {
    const { target, repo } = approval;
    let failure: TomcatWarFailure | undefined;
    const stale = () => {
      const session = this.store.get(sessionId);
      return (
        session.archived || session.cwd !== target.cwd || session.repo !== repo
      );
    };
    try {
      await withWorktreeLock(target.cwd, async () => {
        if (run.stop.signal.aborted) return;
        try {
          await assertOwner(target.cwd, repo);
          if (stale()) throw Error("Session changed");
        } catch {
          throw new TomcatTargetError("changed");
        }
        if (run.stop.signal.aborted) return;
        let markLaunched = () => {};
        const launched = new Promise<void>((resolve) => {
          markLaunched = resolve;
        });
        run.process = startTomcatProcess(target, repo, {
          launched: markLaunched,
          log: (chunk) => {
            const log = appendTomcatLog(run.state.log, chunk);
            run.state.log = log.log;
            run.state.clipped ||= log.clipped;
          },
          deployed: (port) => {
            const phase = advanceTomcatWar(
              run.state.phase,
              "deploy",
              this.runs.get(sessionId) === run,
            );
            if (phase === run.state.phase) return;
            run.port = port;
            run.state.url = `http://127.0.0.1:${port}/`;
            run.state.phase = phase;
          },
        });
        await Promise.race([launched, run.process.completion]);
      });
      if (run.process) {
        const result = await run.process.completion;
        failure =
          result.error ?? (run.stop.signal.aborted ? undefined : "startup");
        run.retryCleanup = result.cleaned
          ? undefined
          : run.process.retryCleanup;
      }
    } catch (error) {
      failure = error instanceof TomcatTargetError ? error.kind : "startup";
    }
    if (run.retryCleanup) {
      run.state.phase = advanceTomcatWar(run.state.phase, "stop", true);
      run.state.error = "cleanup";
      delete run.state.url;
      delete run.state.http;
    } else {
      this.finished(run, failure);
    }
  }

  readonly api = {
    prepareTomcatWar: async (
      id: string,
      war: string,
      home: string,
    ): Promise<TomcatWarApproval | { kind: TomcatWarFailure }> => {
      const initial = this.store.get(id);
      if (this.closing || initial.archived) return { kind: "changed" };
      if (this.busy(id)) return { kind: "busy" };
      const request: { approval?: Approval } = {};
      this.approvals.set(id, request);
      const current = () => this.approvals.get(id) === request;
      try {
        return await withWorktreeLock(initial.cwd, async () => {
          await assertOwner(initial.cwd, initial.repo);
          if (!current()) return { kind: "changed" };
          const target = await tomcatWarTarget(initial.cwd, war, home);
          const session = this.store.get(id);
          if (
            !current() ||
            session.archived ||
            session.cwd !== initial.cwd ||
            session.repo !== initial.repo
          )
            return { kind: "changed" };
          const token = randomUUID();
          request.approval = { token, repo: initial.repo, target };
          return {
            kind: "ready",
            token,
            war,
            cwd: target.cwd,
            bytes: target.archive.bytes,
            digest: target.archive.digest,
            tomcatHome: target.tomcatHome,
            tomcatVersion: target.tomcatVersion,
            java: target.java.executable,
            javaVersion: target.java.version,
          };
        });
      } catch (error) {
        return {
          kind: error instanceof TomcatTargetError ? error.kind : "changed",
        };
      } finally {
        if (!request.approval && current()) this.forgetApproval(id);
      }
    },
    cancelTomcatWar: (id: string, token: string) => {
      if (this.approvals.get(id)?.approval?.token === token)
        this.forgetApproval(id);
    },
    startTomcatWar: (id: string, token: string) => {
      const approval = this.approvals.get(id)?.approval;
      if (this.closing || approval?.token !== token)
        return { kind: "changed" } as const;
      this.forgetApproval(id);
      const session = this.store.get(id);
      if (
        session.archived ||
        session.cwd !== approval.target.cwd ||
        session.repo !== approval.repo
      )
        return { kind: "changed" } as const;
      if (this.busy(id)) return { kind: "busy" } as const;
      const run: Run = {
        state: {
          phase: advanceTomcatWar("stopped", "start", true),
          id: randomUUID(),
          war: approval.target.archive.path,
          log: "",
          clipped: false,
        },
        stop: new AbortController(),
      };
      this.runs.set(id, run);
      run.completion = this.launch(id, run, approval);
      return { kind: "started", id: run.state.id } as const;
    },
    tomcatWarStatus: (id: string) => {
      const run = this.runs.get(id);
      return run && { ...run.state };
    },
    probeTomcatWar: async (
      id: string,
      runId: string,
    ): Promise<TomcatWarProbe> => {
      const run = this.runs.get(id);
      if (
        run?.state.id !== runId ||
        run.state.phase !== "deployed" ||
        !run.process ||
        !run.port
      )
        return { kind: "changed" };
      if (run.checking) return { kind: "busy" };
      run.checking = true;
      try {
        const result = await run.process.probe(run.port, run.stop.signal);
        if (run.state.phase !== "deployed") return { kind: "changed" };
        run.state.http = result;
        return result;
      } finally {
        run.checking = false;
      }
    },
    stopTomcatWar: async (id: string, runId: string) => {
      const run = this.runs.get(id);
      if (run?.state.id === runId) await this.stop(run);
    },
  };
}
