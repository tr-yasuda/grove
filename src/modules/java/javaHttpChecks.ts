import {
  jakartaRestEndpoints,
  micronautHttpEndpoints,
  openFeignEndpoints,
  springMvcEndpoints,
} from "./java.ts";
import type { JakartaRestResult } from "./jakartaRestParser.ts";
import type { MicronautHttpResult } from "./micronautHttpParser.ts";
import type { SpringMvcResult } from "./springMvcParser.ts";

const MAX_CONCURRENT_JAVA_HTTP_CHECKS = 2;
type UnavailableCheck = { kind: "busy" | "cancelled" };
export type JakartaRestCheckResult = JakartaRestResult | UnavailableCheck;
export type MicronautHttpCheckResult = MicronautHttpResult | UnavailableCheck;
export type SpringMvcCheckResult = SpringMvcResult | UnavailableCheck;
export type OpenFeignCheckResult =
  | Awaited<ReturnType<typeof openFeignEndpoints>>
  | UnavailableCheck;
type ActiveCheck = {
  controller: AbortController;
  result: Promise<unknown>;
};

export class JavaHttpChecks {
  private readonly active = new Map<string, ActiveCheck>();
  private closing = false;

  readonly api = {
    springMvcEndpoints: (
      requestId: string,
      text: string,
      fileName: string,
    ): Promise<SpringMvcCheckResult> =>
      this.start(requestId, (signal) =>
        springMvcEndpoints(text, fileName, signal),
      ),
    openFeignEndpoints: (
      requestId: string,
      text: string,
      fileName: string,
    ): Promise<OpenFeignCheckResult> =>
      this.start(requestId, (signal) =>
        openFeignEndpoints(text, fileName, signal),
      ),
    jakartaRestEndpoints: (
      requestId: string,
      text: string,
      fileName: string,
    ): Promise<JakartaRestCheckResult> =>
      this.start(requestId, (signal) =>
        jakartaRestEndpoints(text, fileName, signal),
      ),
    micronautHttpEndpoints: (
      requestId: string,
      text: string,
      fileName: string,
    ): Promise<MicronautHttpCheckResult> =>
      this.start(requestId, (signal) =>
        micronautHttpEndpoints(text, fileName, signal),
      ),
    cancelMicronautHttpEndpoints: (requestId: string) => this.cancel(requestId),
    cancelJakartaRestEndpoints: (requestId: string) => this.cancel(requestId),
    cancelSpringMvcEndpoints: (requestId: string) => this.cancel(requestId),
    cancelOpenFeignEndpoints: (requestId: string) => this.cancel(requestId),
  };

  private start<Result>(
    requestId: string,
    inspect: (signal: AbortSignal) => Promise<Result>,
  ): Promise<Result | UnavailableCheck> {
    if (this.closing) return Promise.resolve({ kind: "cancelled" });
    if (
      this.active.size >= MAX_CONCURRENT_JAVA_HTTP_CHECKS ||
      this.active.has(requestId)
    )
      return Promise.resolve({ kind: "busy" });
    const controller = new AbortController();
    const { signal } = controller;
    const result = inspect(signal)
      .then((result): Result | UnavailableCheck =>
        signal.aborted ? { kind: "cancelled" } : result,
      )
      .catch((error: unknown): UnavailableCheck => {
        if (signal.aborted) return { kind: "cancelled" };
        throw error;
      })
      .finally(() => this.active.delete(requestId));
    this.active.set(requestId, { controller, result });
    return result;
  }

  private cancel(requestId: string) {
    this.active.get(requestId)?.controller.abort();
  }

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
