import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, relative, sep } from "node:path";
import type { Store } from "../../store.ts";
import { checked } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  compileBuffer,
  KOTLIN_INPUT_MAX_BYTES,
  type KotlinResult,
} from "./compiler.ts";

type Check = {
  requestId: string;
  controller: AbortController;
  result: Promise<KotlinResult>;
};

function isInCheckout(root: string, directory: string) {
  const path = relative(root, directory);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

export class KotlinChecks {
  private readonly running = new Map<string, Check>();
  private closing = false;
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  readonly api = {
    checkKotlin: (
      id: string,
      path: string,
      requestId: string,
      text: string,
    ): Promise<KotlinResult> => {
      if (this.closing || !path.endsWith(".kt"))
        return Promise.resolve({ kind: "changed" });
      if (Buffer.byteLength(text, "utf8") > KOTLIN_INPUT_MAX_BYTES)
        return Promise.resolve({ kind: "inputLimit" });
      const { cwd, repo, archived } = this.store.get(id);
      if (archived) return Promise.resolve({ kind: "changed" });

      const previous = this.running.get(id);
      previous?.controller.abort();
      const controller = new AbortController();
      const { signal } = controller;
      const result = (async (): Promise<KotlinResult> => {
        await previous?.result;
        try {
          const activeSession = await withWorktreeLock(cwd, async () => {
            signal.throwIfAborted();
            await assertOwner(cwd, repo, id.slice(0, 8), "session", signal);
            await checked(cwd, path);
            return !this.store.get(id).archived;
          });
          if (!activeSession) return { kind: "changed" };
        } catch {
          return { kind: signal.aborted ? "cancelled" : "changed" };
        }
        try {
          const temporaryRoot = await realpath(tmpdir()).catch(() => undefined);
          if (
            !temporaryRoot ||
            isInCheckout(cwd, temporaryRoot) ||
            isInCheckout(repo, temporaryRoot)
          )
            return { kind: "temporaryDirectory" };
          return await compileBuffer(
            basename(path),
            text,
            signal,
            temporaryRoot,
          );
        } catch {
          return { kind: signal.aborted ? "cancelled" : "failed" };
        }
      })().finally(() => {
        if (this.running.get(id)?.controller === controller)
          this.running.delete(id);
      });
      this.running.set(id, { requestId, controller, result });
      return result;
    },
    cancelKotlinCheck: (id: string, requestId: string) => {
      const check = this.running.get(id);
      if (check?.requestId === requestId) check.controller.abort();
    },
  };

  cancelAll() {
    for (const check of this.running.values()) check.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.running.values()].map(({ result }) => result),
    );
  }
}
