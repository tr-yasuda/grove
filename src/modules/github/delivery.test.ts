import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { Store } from "../../store.ts";
import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubDelivery } from "./delivery.ts";

it("応答を失った操作は再起動後も再送せず、今回の確認だけで再開する", async () => {
  const folder = mkdtempSync(join(tmpdir(), "grove-delivery-"));
  const path = join(folder, "test.db");
  let store = new Store(path);
  try {
    store.add({
      id: "a",
      repo: "test",
      cwd: "tree",
      name: "test",
      base: "a".repeat(40),
      state: "ready",
      archived: 0,
    });
    const draftVersion = crypto.randomUUID();
    let delivery = new GitHubDelivery(store.db);
    const post = vi.fn(async () => {
      throw Error("通信切断");
    });
    await expect(
      delivery.execute("a", "org/test #4 reply", post, draftVersion),
    ).rejects.toThrow(errorWithMessage("通信切断"));
    store.db.close();
    store = new Store(path);
    delivery = new GitHubDelivery(store.db);
    await expect(
      delivery.execute("a", "org/test #4 reply", post, draftVersion),
    ).rejects.toThrow(errorWithMessage("直前の操作"));
    expect(post).toHaveBeenCalledTimes(1);
    const receipt = delivery.uncertain("a")!;
    expect(delivery.pending("a")?.draftVersion).toBe(draftVersion);
    expect(receipt).toMatch(
      /^org\/test #4 reply\s+.*\d{4}-\d{2}-\d{2}T\S+\s+.+/,
    );
    expect(() => delivery.acknowledge("a", "old")).toThrow(
      errorWithMessage("確認対象"),
    );
    delivery.acknowledge("a", receipt, false);
    expect(delivery.appliedVersions("a")).toEqual([]);
    await expect(
      delivery.execute("a", "org/test #4 reply", post, draftVersion),
    ).rejects.toThrow(errorWithMessage("通信切断"));
    expect(() => delivery.acknowledge("a", receipt)).toThrow(
      errorWithMessage("確認対象"),
    );
    delivery.acknowledge("a", delivery.uncertain("a")!, true);
    store.db.close();
    store = new Store(path);
    delivery = new GitHubDelivery(store.db);
    expect(delivery.appliedVersions("a")).toEqual([draftVersion]);
    await expect(
      delivery.execute("a", "reply", post, draftVersion),
    ).rejects.toThrow(errorWithMessage("反映済み"));
    const sent = await delivery.execute(
      "a",
      "org/test #4 reply",
      async () => "ok",
    );
    store.db.close();
    store = new Store(path);
    delivery = new GitHubDelivery(store.db);
    await expect(
      delivery.execute("a", "org/test #4 reply", post, draftVersion),
    ).rejects.toThrow(errorWithMessage("直前の操作"));
    expect(post).toHaveBeenCalledTimes(2);
    expect(delivery.uncertain("a")).toBe(sent.receipt);
    delivery.acknowledge("a", sent.receipt);
    expect(delivery.uncertain("a")).toBeUndefined();
  } finally {
    store.db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
