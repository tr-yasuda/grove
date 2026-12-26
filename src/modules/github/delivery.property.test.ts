import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { Store } from "../../store.ts";
import { GitHubDelivery } from "./delivery.ts";
import { GitHubWritePreflightError } from "./preflight.ts";

const operation = fc.record({
  id: fc.constantFrom("a", "b"),
  event: fc.constantFrom(
    "post",
    "uiLoss",
    "reject",
    "loss",
    "check",
    "foreign",
    "restart",
  ),
});
test.prop(
  [fc.array(operation, { minLength: 1, maxLength: 30 })],
  propertySettings(100),
)(
  "通信切断後は同じセッションの最新の確認でだけ次の送信が可能になる",
  async (steps) => {
    const store = new Store(":memory:");
    try {
      const sessions = ["a", "b"];
      for (const id of sessions)
        store.add({
          id,
          repo: "repo",
          name: id,
          cwd: id,
          base: "a".repeat(40),
          state: "ready",
          archived: 0,
        });
      let delivery = new GitHubDelivery(store.db);
      const waiting = new Map<string, string>();
      for (const { id, event } of steps) {
        if (event === "restart") delivery = new GitHubDelivery(store.db);
        else if (event === "check" || event === "foreign") {
          const receipt =
            waiting.get(event === "check" ? id : id === "a" ? "b" : "a") ??
            "absent";
          if (event === "check" && waiting.has(id)) {
            delivery.acknowledge(id, receipt);
            waiting.delete(id);
          } else
            expect(() => delivery.acknowledge(id, receipt)).toThrow("確認対象");
        } else {
          let invocations = 0;
          const result = delivery.execute(id, "test", async () => {
            invocations++;
            if (event === "reject")
              throw new GitHubWritePreflightError("版違い");
            if (event === "loss") throw Error("通信切断");
            return "ok";
          });
          if (waiting.has(id)) {
            await expect(result).rejects.toThrow("直前の操作");
            expect(invocations).toBe(0);
          } else if (event === "post" || event === "uiLoss") {
            const sent = await result;
            expect(sent.result).toBe("ok");
            if (event === "post") delivery.acknowledge(id, sent.receipt);
            else waiting.set(id, sent.receipt);
          } else if (event === "reject")
            await expect(result).rejects.toThrow("版違い");
          else {
            await expect(result).rejects.toThrow("通信切断");
            const receipt = delivery.uncertain(id);
            expect(receipt).toBeTruthy();
            if (receipt) waiting.set(id, receipt);
          }
        }
        for (const session of sessions)
          expect(delivery.uncertain(session)).toBe(waiting.get(session));
      }
    } finally {
      store.db.close();
    }
  },
);
