import { javaFileStructure } from "./java.ts";
import type { JavaStructureResult } from "./javaStructureParser.ts";

type StructureReply = JavaStructureResult | { kind: "cancelled" };
type StructureRequest = {
  viewId: string;
  text: string;
  fileName: string;
  resolve: (reply: StructureReply) => void;
  reject: (error: unknown) => void;
};

export class JavaStructureChecks {
  private pending?: StructureRequest;
  private active?: {
    viewId: string;
    controller: AbortController;
    settled: Promise<void>;
  };
  private closing = false;
  private readonly inspect: typeof javaFileStructure;

  constructor(inspect = javaFileStructure) {
    this.inspect = inspect;
  }

  readonly api = {
    javaFileStructure: (viewId: string, text: string, fileName: string) =>
      new Promise<StructureReply>((resolve, reject) => {
        if (this.closing) {
          resolve({ kind: "cancelled" });
          return;
        }
        this.pending?.resolve({ kind: "cancelled" });
        this.pending = { viewId, text, fileName, resolve, reject };
        this.startPending();
      }),
    cancelJavaFileStructure: (viewId: string) => {
      if (this.pending?.viewId === viewId) this.cancelPending();
      if (this.active?.viewId === viewId) this.active.controller.abort();
    },
  };

  private startPending() {
    const request = this.pending;
    if (this.active || !request) return;
    this.pending = undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const settled = this.inspect(request.text, request.fileName, signal)
      .finally(() => {
        this.active = undefined;
        this.startPending();
      })
      .then(
        (result) =>
          request.resolve(signal.aborted ? { kind: "cancelled" } : result),
        (error: unknown) => {
          if (signal.aborted) request.resolve({ kind: "cancelled" });
          else request.reject(error);
        },
      );
    this.active = { viewId: request.viewId, controller, settled };
  }

  private cancelPending() {
    this.pending?.resolve({ kind: "cancelled" });
    this.pending = undefined;
  }

  cancelAll() {
    this.cancelPending();
    this.active?.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await this.active?.settled;
  }
}
