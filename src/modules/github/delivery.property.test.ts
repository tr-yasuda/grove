import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { Store } from "../../store.ts";
import { GitHubDelivery } from "./delivery.ts";
import { GitHubWritePreflightError } from "./preflight.ts";

const sessions = ["a", "b"] as const;
type SessionId = (typeof sessions)[number];
const appliedVersion = "12345678-1234-4234-9234-123456789abc";
const unknownVersion = "abcdef01-abcd-4abc-8bcd-abcdef012345";

const operation = fc.record({
  id: fc.constantFrom(...sessions),
  event: fc.constantFrom(
    "post",
    "uiLoss",
    "reject",
    "loss",
    "applied",
    "unapplied",
    "foreign",
    "stale",
    "ackStorageFailure",
  ),
  version: fc.constantFrom(undefined, appliedVersion, unknownVersion),
});

test.prop(
  [
    fc.array(operation, { minLength: 1, maxLength: 15 }),
    fc.array(operation, { minLength: 1, maxLength: 15 }),
  ],
  propertySettings(100),
)(
  "再起動後も同じセッションの最新の確認を求め、反映済みの下書きを再送しない",
  async (beforeSecondRestart, afterSecondRestart) => {
    const folder = mkdtempSync(join(tmpdir(), "grove-delivery-property-"));
    const path = join(folder, "test.db");
    let store: Store | undefined;
    try {
      store = new Store(path);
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
      const waiting = new Map<
        SessionId,
        { uncertain: string; draftVersion: string | undefined }
      >();
      const applied = { a: new Set<string>(), b: new Set<string>() };
      const previous = new Map<SessionId, string>();
      const issued = new Set<string>();

      for (const step of [
        { id: "a", event: "post", version: appliedVersion },
        { id: "a", event: "loss", version: unknownVersion },
        "restart",
        { id: "b", event: "foreign", version: undefined },
        { id: "a", event: "stale", version: undefined },
        { id: "a", event: "post", version: unknownVersion },
        { id: "a", event: "ackStorageFailure", version: undefined },
        { id: "a", event: "unapplied", version: undefined },
        { id: "a", event: "post", version: appliedVersion },
        { id: "a", event: "post", version: unknownVersion },
        { id: "b", event: "reject", version: appliedVersion },
        { id: "b", event: "uiLoss", version: appliedVersion },
        ...beforeSecondRestart,
        "restart",
        ...afterSecondRestart,
      ] as const) {
        if (step === "restart") {
          store.db.close();
          store = undefined;
          store = new Store(path);
          delivery = new GitHubDelivery(store.db);
        } else {
          const { id, event, version } = step;
          const pending = waiting.get(id);
          if (event === "applied" || event === "unapplied") {
            if (pending) {
              delivery.acknowledge(id, pending.uncertain, event === "applied");
              waiting.delete(id);
              previous.set(id, pending.uncertain);
              if (event === "applied" && pending.draftVersion)
                applied[id].add(pending.draftVersion);
            } else {
              expect(() => delivery.acknowledge(id, "absent")).toThrow(
                errorWithMessage("確認対象"),
              );
            }
          } else if (event === "ackStorageFailure") {
            if (pending) {
              store.db.exec(`CREATE TEMP TRIGGER fail_acknowledgement
                BEFORE DELETE ON github_sends
                BEGIN SELECT RAISE(ABORT, '確認の保存失敗'); END`);
              try {
                expect(() =>
                  delivery.acknowledge(id, pending.uncertain),
                ).toThrow(errorWithMessage("確認の保存失敗"));
              } finally {
                store.db.exec("DROP TRIGGER fail_acknowledgement");
              }
            } else {
              expect(() => delivery.acknowledge(id, "absent")).toThrow(
                errorWithMessage("確認対象"),
              );
            }
          } else if (event === "foreign" || event === "stale") {
            const unusable =
              event === "foreign"
                ? waiting.get(id === "a" ? "b" : "a")?.uncertain
                : previous.get(id);
            expect(() =>
              delivery.acknowledge(id, unusable ?? "absent"),
            ).toThrow(errorWithMessage("確認対象"));
          } else {
            let invocations = 0;
            const result = delivery.execute(
              id,
              "test",
              async () => {
                invocations++;
                expect(() => delivery.assertIdle(id)).toThrow(
                  errorWithMessage("お待ち"),
                );
                expect(delivery.pending(id)).toBeUndefined();
                expect(() => delivery.acknowledge(id, "absent")).toThrow(
                  errorWithMessage("操作中"),
                );
                await expect(
                  delivery.execute(id, "duplicate", async () => {
                    invocations++;
                    return "duplicate";
                  }),
                ).rejects.toThrow(errorWithMessage("直前の操作"));
                if (event === "reject")
                  throw new GitHubWritePreflightError("版違い");
                if (event === "loss") throw Error("通信切断");
                return "ok";
              },
              version,
            );

            if (pending || (version && applied[id].has(version))) {
              await expect(result).rejects.toThrow(
                errorWithMessage(pending ? "直前の操作" : "反映済み"),
              );
              expect(invocations).toBe(0);
            } else if (event === "reject") {
              await expect(result).rejects.toThrow(errorWithMessage("版違い"));
              expect(invocations).toBe(1);
            } else {
              let receipt: string | undefined;
              if (event === "loss") {
                await expect(result).rejects.toThrow(
                  errorWithMessage("通信切断"),
                );
                receipt = delivery.uncertain(id);
              } else {
                const sent = await result;
                expect(sent.result).toBe("ok");
                receipt = sent.receipt;
              }
              expect(invocations).toBe(1);
              if (!receipt)
                throw Error("送信結果の確認に必要な識別子がありません。");
              expect(issued.has(receipt)).toBe(false);
              issued.add(receipt);
              if (event === "post") {
                delivery.acknowledge(id, receipt);
                previous.set(id, receipt);
                if (version) applied[id].add(version);
              } else {
                waiting.set(id, { uncertain: receipt, draftVersion: version });
              }
            }
          }
        }
        for (const id of sessions) {
          expect(delivery.pending(id)).toEqual(waiting.get(id));
          expect(new Set(delivery.appliedVersions(id))).toEqual(applied[id]);
        }
      }
    } finally {
      store?.db.close();
      rmSync(folder, { recursive: true, force: true });
    }
  },
  30_000,
);
