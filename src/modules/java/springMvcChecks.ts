import { springMvcEndpoints } from "./java.ts";
import type { SpringMvcResult } from "./springMvcParser.ts";

const MAX_CONCURRENT_SPRING_MVC_CHECKS = 2;
export type SpringMvcCheckResult =
  | SpringMvcResult
  | { kind: "busy" | "cancelled" };
type ActiveCheck = {
  controller: AbortController;
  result: Promise<SpringMvcCheckResult>;
};

export class SpringMvcChecks {
  private readonly active = new Map<string, ActiveCheck>();
  private readonly inspect: typeof springMvcEndpoints;
  private closing = false;

  constructor(inspect = springMvcEndpoints) {
    this.inspect = inspect;
  }

  readonly api = {
    springMvcEndpoints: (
      requestId: string,
      text: string,
      fileName: string,
    ): Promise<SpringMvcCheckResult> => {
      if (this.closing) return Promise.resolve({ kind: "cancelled" });
      if (
        this.active.size >= MAX_CONCURRENT_SPRING_MVC_CHECKS ||
        this.active.has(requestId)
      )
        return Promise.resolve({ kind: "busy" });
      const controller = new AbortController();
      const { signal } = controller;
      const result = this.inspect(text, fileName, signal)
        .then((result): SpringMvcCheckResult =>
          signal.aborted ? { kind: "cancelled" } : result,
        )
        .catch((error: unknown): SpringMvcCheckResult => {
          if (signal.aborted) return { kind: "cancelled" };
          throw error;
        })
        .finally(() => this.active.delete(requestId));
      this.active.set(requestId, { controller, result });
      return result;
    },
    cancelSpringMvcEndpoints: (requestId: string) => {
      this.active.get(requestId)?.controller.abort();
    },
  };

  cancelAll() {
    for (const { controller } of this.active.values()) controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.active.values()].map(({ result }) => result),
    );
  }
}
