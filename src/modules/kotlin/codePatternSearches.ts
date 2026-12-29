import type { Store } from "../../store.ts";
import type { KotlinPatternResult } from "./codePatternContract.ts";
import { inspectKotlinCodePattern } from "./codePatternProcess.ts";
import { kotlinTemporaryRoot } from "./toolProcess.ts";

type SearchWorkspace = Pick<
  ReturnType<Store["get"]>,
  "cwd" | "repo" | "archived"
>;

export class KotlinCodePatternSearches {
  private active?: {
    id: string;
    controller: AbortController;
    reply: Promise<KotlinPatternResult>;
  };
  private closing = false;
  private readonly workspace: (id: string) => SearchWorkspace;

  constructor(workspace: (id: string) => SearchWorkspace) {
    this.workspace = workspace;
  }

  readonly api = {
    searchKotlinCodePattern: (
      sessionId: string,
      id: string,
      text: string,
      expression: string,
    ): Promise<KotlinPatternResult> => {
      if (this.closing) return Promise.resolve({ kind: "cancelled" });
      if (this.active) return Promise.resolve({ kind: "busy" });
      const controller = new AbortController();
      const { signal } = controller;
      const reply = (async (): Promise<KotlinPatternResult> => {
        const { cwd, repo, archived } = this.workspace(sessionId);
        if (archived) return { kind: "changed" };
        const temporaryRoot = await kotlinTemporaryRoot(cwd, repo);
        if (!temporaryRoot) return { kind: "temporaryDirectory" };
        return await inspectKotlinCodePattern(
          text,
          expression,
          signal,
          temporaryRoot,
        );
      })()
        .catch((): KotlinPatternResult => ({ kind: "failed" }))
        .then((result): KotlinPatternResult =>
          signal.aborted ? { kind: "cancelled" } : result,
        )
        .finally(() => {
          this.active = undefined;
        });
      this.active = { id, controller, reply };
      return reply;
    },
    cancelKotlinCodePattern: (id: string) => {
      if (this.active?.id === id) this.cancelAll();
    },
  };

  cancelAll() {
    this.active?.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await this.active?.reply;
  }
}
