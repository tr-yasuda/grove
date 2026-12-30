import assert from "node:assert/strict";
import type { Service } from "../../src/service.ts";

export function editorRequests(api: Partial<Service["api"]>) {
  const pending = new Set<Promise<unknown>>();

  function invoke(operation: string, ...args: unknown[]) {
    if (operation === "setDialogLanguage") return;
    assert(Object.hasOwn(api, operation), operation);
    const handler: unknown = Reflect.get(api, operation);
    assert(typeof handler === "function", operation);
    const request = Promise.resolve(Reflect.apply(handler, api, args));
    pending.add(request);
    return request.finally(() => pending.delete(request));
  }

  // 保存済みの表示後も inspect が Git オブジェクトと SQLite を更新することがある。
  async function drain() {
    await Promise.allSettled(pending);
  }

  return { invoke, drain };
}
