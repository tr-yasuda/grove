type RejectedAnalysis = { kind: "busy" | "cancelled" };

type ActiveRequest<Result> = {
  id: string;
  controller: AbortController;
  result: Promise<Result | RejectedAnalysis>;
};

export class JavaAnalysisRequests<Result> {
  private active?: ActiveRequest<Result>;
  private closing = false;

  run(
    id: string,
    inspect: (signal: AbortSignal) => Promise<Result>,
  ): Promise<Result | RejectedAnalysis> {
    if (this.closing) return Promise.resolve({ kind: "cancelled" });
    if (this.active) return Promise.resolve({ kind: "busy" });
    const controller = new AbortController();
    const { signal } = controller;
    const result = inspect(signal)
      .then((result): Result | RejectedAnalysis =>
        signal.aborted ? { kind: "cancelled" } : result,
      )
      .catch((error: unknown): RejectedAnalysis => {
        if (signal.aborted) return { kind: "cancelled" };
        throw error;
      })
      .finally(() => {
        this.active = undefined;
      });
    this.active = { id, controller, result };
    return result;
  }

  cancel(id: string) {
    if (this.active?.id === id) this.cancelAll();
  }

  cancelAll() {
    this.active?.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(this.active ? [this.active.result] : []);
  }
}
