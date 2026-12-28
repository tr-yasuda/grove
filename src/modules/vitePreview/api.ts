import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Store } from "../../store.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import { readWorktreeLocation } from "../editor/location.ts";
import { worktreeIdentity } from "../nodeRun/target.ts";
import {
  advanceVitePreview,
  canReadVitePreviewException,
  type VitePreviewApi,
  type VitePreviewFailure,
  type VitePreviewStatus,
} from "./contract.ts";
import type { createVitePreviewWindow } from "../../platform/vitePreviewWindow.ts";
import {
  vitePreviewTarget,
  recheckViteTarget,
  type VitePreviewTarget,
  UnsupportedViteVersion,
  ViteTargetChanged,
} from "./target.ts";
import { startViteTransport } from "./transport.ts";
import type { PreviewSourceLocation } from "./exceptionSource.ts";

type Approval = { token: string; target: VitePreviewTarget };
type SourceReference = NonNullable<
  ReturnType<typeof createVitePreviewWindow>["exceptionSource"]
>;
type SourceCheck = { reference: SourceReference } & (
  | { kind: "checking" | "changed" | "unavailable" }
  | { kind: "available"; location: PreviewSourceLocation & { session: string } }
);
type PreviewRun = {
  status: VitePreviewStatus;
  target: VitePreviewTarget;
  transport?: ReturnType<typeof startViteTransport>;
  window?: ReturnType<typeof createVitePreviewWindow>;
  cleanup?: Promise<void>;
  sourceCheck?: SourceCheck;
};

export class VitePreviews {
  private readonly approvals = new Map<string, { approval?: Approval }>();
  private readonly runs = new Map<string, PreviewRun>();
  private closing = false;
  private readonly store: Store;
  private readonly createWindow: typeof createVitePreviewWindow;

  constructor(store: Store, createWindow: typeof createVitePreviewWindow) {
    this.store = store;
    this.createWindow = createWindow;
  }

  busy(id: string) {
    const phase = this.runs.get(id)?.status.phase;
    return phase === "starting" || phase === "ready" || phase === "stopping";
  }

  get active() {
    return [...this.runs.keys()].some((id) => this.busy(id));
  }

  forgetApproval(id: string) {
    this.approvals.delete(id);
  }

  private readExceptionFile(
    run: PreviewRun,
    location: PreviewSourceLocation & { session: string },
    current: () => boolean,
  ) {
    const { cwd, rootIdentity } = run.target;
    return withWorktreeLock(cwd, async () => {
      if (!current()) return;
      try {
        const session = this.store.get(location.session);
        if (session.archived || resolve(session.cwd) !== cwd) return;
        await assertOwner(cwd, session.repo);
        if (!current() || worktreeIdentity(cwd) !== rootIdentity) return;
        const opened = await readWorktreeLocation(cwd, location);
        if (opened && current() && worktreeIdentity(cwd) === rootIdentity)
          return { location, ...opened };
      } catch {
        return;
      }
    });
  }

  private async checkExceptionSource(id: string, run: PreviewRun) {
    const reference = run.window?.exceptionSource;
    if (!reference || run.sourceCheck?.kind === "checking") return;
    const current = () => run.window?.exceptionSource === reference;
    run.sourceCheck = { reference, kind: "checking" };
    try {
      const mapped = await reference.read();
      if (!current() || !mapped) return;
      const location = { session: id, ...mapped };
      const opened = await this.readExceptionFile(run, location, current);
      if (current())
        run.sourceCheck = opened
          ? { reference, kind: "available", location }
          : { reference, kind: "changed" };
    } finally {
      if (run.sourceCheck?.kind === "checking")
        run.sourceCheck = { reference, kind: "unavailable" };
      // 例外が続いても Chromium に本文を要求するのは同時に一度だけ。
      if (run.window?.exceptionSource && !current())
        void this.checkExceptionSource(id, run);
    }
  }

  private stop(id: string, run: PreviewRun, failure?: VitePreviewFailure) {
    const current = this.runs.get(id) === run;
    const phase = advanceVitePreview(run.status.phase, "stop", current);
    const retry =
      current && phase === "stopping" && run.status.failure === "cleanup";
    if (phase === run.status.phase && !retry) return;
    run.status = { ...run.status, phase, failure };
    const window = run.window;
    delete run.window;
    delete run.sourceCheck;
    run.cleanup = (async () => {
      try {
        await window?.close();
      } catch {
        run.status.failure ??= "renderer";
      }
      try {
        await run.transport?.close();
      } catch {
        run.status.failure = "cleanup";
        return;
      }
      run.status.phase = advanceVitePreview(
        run.status.phase,
        "closed",
        this.runs.get(id) === run,
      );
      delete run.transport;
    })();
  }

  private async launch(
    id: string,
    run: PreviewRun,
    approval: Approval,
    repo: string,
  ) {
    const { target } = approval;
    const starting = () =>
      this.runs.get(id) === run && run.status.phase === "starting";
    const showing = () =>
      this.runs.get(id) === run && run.status.phase === "ready";
    try {
      const endpoint = await withWorktreeLock(target.cwd, async () => {
        if (!starting()) return;
        await assertOwner(target.cwd, repo);
        if (!starting()) return;
        const session = this.store.get(id);
        if (
          session.archived ||
          session.repo !== repo ||
          resolve(session.cwd) !== target.cwd
        )
          throw new ViteTargetChanged();
        const verified = recheckViteTarget(target.cwd, target.identity);
        run.transport = startViteTransport(verified, (failure) => {
          this.stop(id, run, showing() ? failure : "startup");
        });
        return run.transport.ready;
      });
      if (!endpoint || !starting()) return;
      const preview = this.createWindow(endpoint, {
        page: (status) => {
          if (showing()) run.status.page = status;
        },
        exception: () => {
          if (!showing()) return;
          run.status.exceptions++;
          void this.checkExceptionSource(id, run);
        },
        httpError: (status) => {
          if (!showing()) return;
          run.status.httpErrors++;
          run.status.lastHttpStatus = status;
        },
        closed: () => this.stop(id, run),
        rendererExited: () => this.stop(id, run, "renderer"),
      });
      run.window = preview;
      await preview.prepare();
      if (!starting()) return;
      run.status.phase = advanceVitePreview(run.status.phase, "ready", true);
      run.status.page = "loading";
      preview.show();
    } catch (error) {
      this.stop(
        id,
        run,
        error instanceof ViteTargetChanged ? "changed" : "startup",
      );
    }
  }

  readonly api: VitePreviewApi = {
    prepareVitePreview: async (id) => {
      if (process.platform !== "linux") return { kind: "unsupported" };
      const session = this.store.get(id);
      if (this.closing || session.archived) return { kind: "changed" };
      if (this.busy(id)) return { kind: "busy" };
      const request: { approval?: Approval } = {};
      this.approvals.set(id, request);
      const cwd = resolve(session.cwd);
      return withWorktreeLock(cwd, async () => {
        try {
          await assertOwner(cwd, session.repo);
          if (this.approvals.get(id) !== request || this.store.get(id).archived)
            return { kind: "changed" };
          const target = vitePreviewTarget(cwd);
          if (!target) {
            this.forgetApproval(id);
            return { kind: "unavailable" };
          }
          const token = randomUUID();
          request.approval = { token, target };
          return {
            kind: "ready",
            token,
            cwd,
            node: target.node,
            vite: target.vite,
          };
        } catch (error) {
          if (this.approvals.get(id) === request) this.forgetApproval(id);
          return {
            kind:
              error instanceof UnsupportedViteVersion
                ? "viteVersion"
                : "changed",
          };
        }
      });
    },
    cancelVitePreviewApproval: (id, token) => {
      if (this.approvals.get(id)?.approval?.token === token)
        this.forgetApproval(id);
    },
    startVitePreview: (id, token) => {
      const approval = this.approvals.get(id)?.approval;
      if (this.closing || approval?.token !== token) return { kind: "changed" };
      this.forgetApproval(id);
      const session = this.store.get(id);
      if (session.archived || approval.target.cwd !== resolve(session.cwd))
        return { kind: "changed" };
      if (this.busy(id)) return { kind: "busy" };
      const run: PreviewRun = {
        target: approval.target,
        status: {
          id: randomUUID(),
          phase: advanceVitePreview(
            this.runs.get(id)?.status.phase ?? "idle",
            "start",
            true,
          ),
          exceptions: 0,
          httpErrors: 0,
        },
      };
      this.runs.set(id, run);
      void this.launch(id, run, approval, session.repo);
      return { ...run.status };
    },
    vitePreviewStatus: (id) => {
      const run = this.runs.get(id);
      if (!run) return;
      if (!run.window?.hasCurrentException) return { ...run.status };
      const reference = run.window.exceptionSource;
      return {
        ...run.status,
        exceptionSource: reference
          ? run.sourceCheck?.reference === reference
            ? run.sourceCheck.kind
            : "checking"
          : "unavailable",
      };
    },
    readVitePreviewException: async (id, runId, exception) => {
      const run = this.runs.get(id);
      const check = run?.sourceCheck;
      if (!run || check?.kind !== "available") return;
      const current = () =>
        canReadVitePreviewException({
          phase: run.status.phase,
          runMatches: this.runs.get(id) === run && run.status.id === runId,
          exceptionMatches: run.status.exceptions === exception,
          currentSource: run.window?.exceptionSource === check.reference,
        });
      if (!current()) return;
      const opened = await this.readExceptionFile(run, check.location, current);
      if (!opened && current())
        run.sourceCheck = { reference: check.reference, kind: "changed" };
      return opened;
    },
    reloadVitePreview: (id, runId) => {
      const run = this.runs.get(id);
      return (
        run?.status.id === runId &&
        run.status.phase === "ready" &&
        (run.window?.reload() ?? false)
      );
    },
    stopVitePreview: (id, runId) => {
      const run = this.runs.get(id);
      if (run?.status.id === runId) this.stop(id, run);
    },
  };

  cancelAll() {
    this.approvals.clear();
    for (const [id, run] of this.runs) this.stop(id, run);
  }

  get hasUnconfirmedExit() {
    return [...this.runs.values()].some(
      ({ status }) => status.failure === "cleanup",
    );
  }

  async retryUnconfirmedExit() {
    const failed = [...this.runs].filter(
      ([, run]) => run.status.failure === "cleanup",
    );
    for (const [id, run] of failed) this.stop(id, run);
    await Promise.all(failed.map(([, run]) => run.cleanup));
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.all([...this.runs.values()].map((run) => run.cleanup));
  }
}
