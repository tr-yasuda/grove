import { inspectJavaCodePattern } from "./java.ts";
import type {
  JavaCodePatternQuery,
  JavaCodePatternResult,
} from "./javaCodePatternContract.ts";

export type JavaCodePatternReply =
  | JavaCodePatternResult
  | { kind: "busy" | "cancelled" };

type ActiveRequest = {
  id: string;
  controller: AbortController;
  result: Promise<JavaCodePatternReply>;
};

export class JavaCodePatternChecks {
  private active?: ActiveRequest;
  private closing = false;
  private readonly inspect: typeof inspectJavaCodePattern;

  constructor(inspect = inspectJavaCodePattern) {
    this.inspect = inspect;
  }

  readonly api = {
    javaCodePattern: (
      id: string,
      fileName: string,
      query: JavaCodePatternQuery,
    ): Promise<JavaCodePatternReply> => {
      if (this.closing) return Promise.resolve({ kind: "cancelled" });
      if (this.active) return Promise.resolve({ kind: "busy" });
      const controller = new AbortController();
      const { signal } = controller;
      const result = this.inspect(fileName, query, signal)
        .then((result): JavaCodePatternReply =>
          signal.aborted ? { kind: "cancelled" } : result,
        )
        .catch((error: unknown): JavaCodePatternReply => {
          if (signal.aborted) return { kind: "cancelled" };
          throw error;
        })
        .finally(() => {
          this.active = undefined;
        });
      this.active = { id, controller, result };
      return result;
    },
    cancelJavaCodePattern: (id: string) => {
      if (this.active?.id === id) this.cancelAll();
    },
  };

  cancelAll() {
    this.active?.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(this.active ? [this.active.result] : []);
  }
}
