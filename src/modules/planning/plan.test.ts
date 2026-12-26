import { expect, it, vi } from "vitest";
import { Store } from "../../store.ts";
import { plan } from "./plan.ts";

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
    expect(() => link("c", "a")).toThrow("循環");
    expect(selected().waiting).toEqual(["b", "c"]);
    const start = {
      kind: "start" as const,
      task: "a",
      limit: 1,
      revision: selected().revision,
      prompt: "依頼",
    };
    expect(() => apply(start)).toThrow("依存先");
    for (const id of ["c", "b"]) {
      store.state(id, "completed");
      store.log(id, "delta", "ok");
    }
    expect(() => apply(start)).toThrow("依存先");
    start.revision = selected().revision;
    active = 1;
    expect(() => apply(start)).toThrow("実行枠");
    expect(run).not.toHaveBeenCalled();
    active = 0;
    store.point("b", "a".repeat(40), "Snapshot");
    expect(() => apply(start)).toThrow("依存先");
    expect(selected().outdated).toContain("b");
    start.revision = selected().revision;
    apply(start);
    expect(run).toHaveBeenCalledExactlyOnceWith("a", "依頼");
  } finally {
    store.db.close();
  }
});
