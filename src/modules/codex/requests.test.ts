import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { expect, it, vi } from "vitest";
import { TurnActivity } from "./activity.ts";
import type { AgentEvent } from "./protocol.ts";
import { ServerRequests } from "./requests.ts";

it("秘密入力を表示せず、質問が混在しても一部だけ回答する扱いにしない", () => {
  const emit = vi.fn();
  const reply = vi.fn();
  const requests = new ServerRequests(emit, reply, new Map());
  expect(
    requests.handle(
      "item/tool/requestUserInput",
      {
        questions: [
          { id: "regular", question: "どの版？" },
          { id: "secret", question: "秘密入力", isSecret: true },
        ],
      },
      "mixed",
    ),
  ).toBe(false);
  expect(emit).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
});

it("追加権限を拒否した場合は、このターンへ権限を付与せず返信する", () => {
  const events: AgentEvent[] = [];
  const reply = vi.fn();
  const requests = new ServerRequests(
    (event) => events.push(event),
    reply,
    new Map(),
  );
  expect(
    requests.handle(
      "item/permissions/requestApproval",
      {
        permissions: { network: { enabled: true } },
      },
      "one-turn",
    ),
  ).toBe(true);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    kind: "approval",
    options: ["decline", "accept"],
  });
  expect(events[0].text).toContain("このターンのみ");
  expect(reply).not.toHaveBeenCalled();
  const key = events[0].id;
  if (!key) throw Error("承認キーがありません");
  requests.answer(key, "decline");
  expect(reply).toHaveBeenCalledExactlyOnceWith({
    id: "one-turn",
    result: { permissions: {}, scope: "turn" },
  });
});

it("確認した差分が消えて許可しか選べない場合は、以前の承認も取り消す", () => {
  const events: AgentEvent[] = [];
  const reply = vi.fn();
  const activity = new TurnActivity(vi.fn());
  const requests = new ServerRequests(
    (event) => events.push(event),
    reply,
    activity.pendingPatches,
  );
  activity.event("item/fileChange/patchUpdated", {
    itemId: "file",
    changes: [{ path: "greeting.txt", diff: "+こんにちは" }],
  });
  expect(
    requests.handle(
      "item/fileChange/requestApproval",
      {
        itemId: "file",
        availableDecisions: ["accept"],
      },
      "change",
    ),
  ).toBe(true);
  const key = events[0]?.id;
  if (!key) throw Error("承認キーがありません");
  expect(events[0]).toMatchObject({
    kind: "approval",
    options: ["accept"],
    fileApproval: { changes: [{ path: "greeting.txt", diff: "+こんにちは" }] },
  });
  requests.patchChanged("other", false);
  expect(events).toHaveLength(1);
  activity.event("item/fileChange/patchUpdated", {
    itemId: "file",
    changes: [],
  });
  expect(() => requests.patchChanged("file", false)).toThrow(
    errorWithMessage(/更新された差分/),
  );
  expect(events).toHaveLength(2);
  expect(events[1]).toMatchObject({ kind: "resolved", id: key });
  expect(() => requests.answer(key, "accept")).toThrow(
    errorWithMessage(/終了/),
  );
  expect(reply).not.toHaveBeenCalled();
});
