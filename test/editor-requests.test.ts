import { setImmediate } from "node:timers/promises";
import { expect, test } from "vitest";
import { deferred } from "./deferred.ts";
import { editorRequests } from "./fixtures/editorRequests.ts";

test("片付けは先に失敗した要求があっても保存後の検査が済むまで待つ", async () => {
  const release = deferred<void>();
  const requests = editorRequests({
    async inspect(id) {
      if (id === "saving") await release.promise;
      throw Error(id);
    },
  });
  const first = requests.invoke("inspect", "failed");
  const last = requests.invoke("inspect", "saving");
  let finished = false;
  const drain = requests.drain().then(() => {
    finished = true;
  });
  await expect(first).rejects.toThrow("failed");
  await setImmediate();
  expect(finished).toBe(false);
  release.resolve();
  await expect(last).rejects.toThrow("saving");
  await drain;
  expect(finished).toBe(true);
});
