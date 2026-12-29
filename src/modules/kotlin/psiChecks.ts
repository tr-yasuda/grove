import type { Store } from "../../store.ts";
import type { KotlinPatternResult } from "./codePatternContract.ts";
import { inspectKotlinCodePattern } from "./codePatternProcess.ts";
import type { KtorRoutesResult } from "./ktorRoutesContract.ts";
import { inspectKtorRoutes } from "./ktorRoutesProcess.ts";
import { kotlinTemporaryRoot } from "./toolProcess.ts";

type Workspace = Pick<ReturnType<Store["get"]>, "cwd" | "repo" | "archived">;
type Inspection = "pattern" | "routes";
type CheckFailure = {
  kind: "busy" | "cancelled" | "changed" | "failed" | "temporaryDirectory";
};

export class KotlinPsiChecks {
  private active?: {
    inspection: Inspection;
    id: string;
    controller: AbortController;
    reply: Promise<unknown>;
  };
  private closing = false;
  private readonly workspace: (id: string) => Workspace;

  constructor(workspace: (id: string) => Workspace) {
    this.workspace = workspace;
  }

  readonly api = {
    searchKotlinCodePattern: (
      sessionId: string,
      id: string,
      text: string,
      expression: string,
    ): Promise<KotlinPatternResult> =>
      this.inspect("pattern", sessionId, id, (signal, temporaryRoot) =>
        inspectKotlinCodePattern(text, expression, signal, temporaryRoot),
      ),
    cancelKotlinCodePattern: (id: string) => this.cancel("pattern", id),
    inspectKtorRoutes: (
      sessionId: string,
      id: string,
      text: string,
    ): Promise<KtorRoutesResult> =>
      this.inspect("routes", sessionId, id, (signal, temporaryRoot) =>
        inspectKtorRoutes(text, signal, temporaryRoot),
      ),
    cancelKtorRoutes: (id: string) => this.cancel("routes", id),
  };

  private inspect<Result>(
    inspection: Inspection,
    sessionId: string,
    id: string,
    run: (signal: AbortSignal, temporaryRoot: string) => Promise<Result>,
  ): Promise<Result | CheckFailure> {
    if (this.closing) return Promise.resolve({ kind: "cancelled" });
    if (this.active) return Promise.resolve({ kind: "busy" });
    const controller = new AbortController();
    const { signal } = controller;
    const reply = (async (): Promise<Result | CheckFailure> => {
      const { cwd, repo, archived } = this.workspace(sessionId);
      if (archived) return { kind: "changed" };
      const temporaryRoot = await kotlinTemporaryRoot(cwd, repo);
      if (!temporaryRoot) return { kind: "temporaryDirectory" };
      return await run(signal, temporaryRoot);
    })()
      .catch((): CheckFailure => ({ kind: "failed" }))
      .then((result): Result | CheckFailure =>
        signal.aborted ? { kind: "cancelled" } : result,
      )
      .finally(() => {
        this.active = undefined;
      });
    this.active = { inspection, id, controller, reply };
    return reply;
  }

  private cancel(inspection: Inspection, id: string) {
    if (this.active?.inspection === inspection && this.active.id === id)
      this.cancelAll();
  }

  cancelAll() {
    this.active?.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await this.active?.reply;
  }
}
