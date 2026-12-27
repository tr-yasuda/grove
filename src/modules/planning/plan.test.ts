import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { expect, it, vi } from "vitest";
import { Store } from "../../store.ts";
import { plan, planOperation } from "./plan.ts";

it("間接依存の循環・古い実行許可・枠超過を拒否してから起動する", () => {
  const store = new Store(":memory:");
  try {
    for (const id of ["a", "b", "c"])
      store.add({
        id,
        cwd: id,
        repo: "repo",
        name: id,
        base: "abc",
        state: "ready",
        archived: 0,
      });
    const run = vi.fn();
    let active = 0;
    const apply = (op: Parameters<typeof plan>[2]) =>
      plan(store, { active: () => active, busy: () => false, run }, op);
    const link = (task: string, prerequisite: string) =>
      apply({ kind: "link", task, prerequisite });
    const selected = () =>
      apply({ kind: "read", task: "a" }).rows.find((r) => r.id === "a")!;
    link("a", "b");
    link("b", "c");
    expect(() => link("c", "a")).toThrow(errorWithMessage("循環"));
    expect(selected().waiting).toEqual(["b", "c"]);
    const start = {
      kind: "start" as const,
      task: "a",
      limit: 1,
      revision: selected().revision,
      prompt: "依頼",
    };
    expect(() => apply(start)).toThrow(errorWithMessage("依存先"));
    for (const id of ["c", "b"]) {
      store.state(id, "completed");
      store.log(id, "delta", "ok");
    }
    expect(() => apply(start)).toThrow(errorWithMessage("依存先"));
    start.revision = selected().revision;
    active = 1;
    expect(() => apply(start)).toThrow(errorWithMessage("実行枠"));
    expect(run).not.toHaveBeenCalled();
    active = 0;
    store.point("b", "a".repeat(40), "Snapshot");
    expect(() => apply(start)).toThrow(errorWithMessage("依存先"));
    expect(selected().outdated).toContain("b");
    start.revision = selected().revision;
    apply(start);
    expect(run).toHaveBeenCalledExactlyOnceWith("a", "依頼");
  } finally {
    store.db.close();
  }
});

it("依存の合流を一件にまとめ、実行中やアーカイブ済みの作業先では依存の変更と起動を拒否する", () => {
  const store = new Store(":memory:");
  try {
    for (const id of ["app", "client", "shared"])
      store.add({
        id,
        cwd: id,
        repo: "repo",
        name: id,
        base: "abc",
        state: "completed",
        archived: 0,
      });
    const running = new Set<string>();
    const run = vi.fn();
    const apply = (op: Parameters<typeof plan>[2]) =>
      plan(
        store,
        { active: () => running.size, busy: (id) => running.has(id), run },
        op,
      );
    const selected = () => apply({ kind: "read", task: "app" }).rows[0];
    apply({ kind: "link", task: "app", prerequisite: "client" });
    apply({ kind: "link", task: "app", prerequisite: "shared" });
    apply({ kind: "link", task: "client", prerequisite: "shared" });
    const cycle = {
      kind: "link" as const,
      task: "shared",
      prerequisite: "app",
    };
    expect(() => apply(cycle)).toThrow(errorWithMessage("循環"));
    const unlink = {
      kind: "unlink" as const,
      task: "app",
      prerequisite: "shared",
    };
    const start = {
      kind: "start" as const,
      task: "app",
      limit: 3,
      revision: selected().revision,
      prompt: "確認",
    };
    running.add("shared");
    expect(selected().waiting).toEqual(["shared"]);
    expect(() => apply(start)).toThrow(errorWithMessage("再取得"));
    running.clear();
    running.add("app");
    expect(() => apply(unlink)).toThrow(errorWithMessage("実行中"));
    expect(() => apply(start)).toThrow(errorWithMessage("再取得"));
    expect(selected().direct).toEqual(["client", "shared"]);
    running.clear();
    expect(apply(unlink).rows[0].direct).toEqual(["client"]);
    store.archive("shared", true);
    expect(selected().waiting).toEqual(["shared"]);
    expect(() => apply({ ...unlink, kind: "link" })).toThrow(
      errorWithMessage("アーカイブ"),
    );
    store.archive("app", true);
    expect(() => apply(unlink)).toThrow(errorWithMessage("アーカイブ"));
    expect(() => apply(start)).toThrow(errorWithMessage("再取得"));
    expect(run).not.toHaveBeenCalled();
  } finally {
    store.db.close();
  }
});

it("依頼内容が空白だけなら起動要求を受け付けない", () => {
  const request = {
    kind: "start",
    task: "app",
    limit: 1,
    revision: "reviewed",
  };
  expect(
    planOperation.safeParse({ ...request, prompt: " \n\t " }).success,
  ).toBe(false);
  expect(
    planOperation.safeParse({ ...request, prompt: " 確認 " }).success,
  ).toBe(true);
});
