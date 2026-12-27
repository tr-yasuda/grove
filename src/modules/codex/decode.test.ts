import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { expect, it } from "vitest";
import { DecodeError, decodeMessage } from "./decode.ts";
import { ServerRequests } from "./requests.ts";

function request(method: string, params: object) {
  return JSON.stringify({
    method,
    id: 0,
    params: { threadId: "thread", turnId: "turn", itemId: "item", ...params },
  });
}
const command = "item/commandExecution/requestApproval";
const permission = "item/permissions/requestApproval";
it("不正な受信データを拒否し、エラーに受信フレームや依頼文を含めない", () => {
  const privateText = "never print me";
  for (const line of [
    `${privateText} broken`,
    "null",
    "[]",
    "{}",
    '{"id":1,"error":{"message":"error"},"result":{}}',
    '{"id":1,"method":"warning","error":{"message":"error"}}',
    '{"method":"warning","id":1,"params":{"message":"warning"}}',
    '{"id":1e900,"result":{}}',
    '{"id":2,"result":{"thread":{"id":false}}}',
    '{"id":3,"result":{"turn":{"id":"turn","status":{}}}}',
    '{"method":"item/agentMessage/delta","params":{"delta":[]}}',
    '{"method":"item/fileChange/patchUpdated","params":{"itemId":"item","changes":[{"path":"src"}]}}',
    JSON.stringify({
      method: "item/agentMessage/delta",
      params: { delta: "\ud800" },
    }),
    request(command, {
      command: privateText,
      availableDecisions: "not-accept",
    }),
    request(command, {
      command: privateText,
      availableDecisions: { accept: true },
    }),
    request(permission, { permissions: { network: { enabled: "true" } } }),
    request(permission, { permissions: { futureGrant: true } }),
    request("item/tool/requestUserInput", {
      questions: [
        { id: "a", question: "first" },
        { id: "a", question: "second" },
      ],
    }),
  ]) {
    expect(() => decodeMessage(line)).toThrow(DecodeError);
    expect(() => decodeMessage(line)).not.toThrow(privateText);
  }
});
it("セッション全体のファイル操作許可を単一のパッチに対する許可として扱わない", () => {
  const fileRequest = "item/fileChange/requestApproval";
  expect(() =>
    decodeMessage(request(fileRequest, { grantRoot: "/work" })),
  ).toThrow(errorWithMessage(/セッション全体/));
  expect(
    decodeMessage(request(fileRequest, { grantRoot: null })).params?.itemId,
  ).toBe("item");
});
it("nullを許すフィールドと追加の文脈、明示された回答の制限を保持する", () => {
  const line = request(command, {
    command: null,
    networkApprovalContext: { host: "test.invalid" },
    availableDecisions: ["decline", { applyNetworkPolicyAmendment: {} }],
  });
  const { method, params, id } = decodeMessage(line);
  if (!method || id === undefined || !params) throw Error("Expected request");
  const requests = new ServerRequests(
    (event) => {
      expect(event.text).toContain("test.invalid");
      expect(event.options).toEqual(["decline"]);
    },
    () => {},
    new Map(),
  );
  expect(requests.handle(method, params, id)).toBe(true);
  expect(
    decodeMessage(request(command, { availableDecisions: null })).params
      ?.availableDecisions,
  ).toBeUndefined();
  expect(
    decodeMessage(
      '{"id":3,"result":{"turn":{"id":"t","status":"inProgress","error":null}}}',
    ).result?.turn?.status,
  ).toBe("inProgress");
  expect(
    decodeMessage(
      '{"method":"warning","params":{"threadId":null,"message":"cool"}}',
    ).params?.message,
  ).toBe("cool");
  expect(
    decodeMessage(
      request("item/tool/requestUserInput", {
        questions: [{ id: "q", question: "choose", options: null }],
      }),
    ).params?.questions?.[0].options,
  ).toBeUndefined();
});
it("未対応のRPCは拒否に必要なメソッドとIDを残し、解釈できない通知は無視する", () => {
  expect(decodeMessage(request("future/approval", { command: 1 }))).toEqual({
    method: "future/approval",
    id: 0,
  });
  expect(
    decodeMessage('{"method":"future/notification","params":false}'),
  ).toEqual({ method: "future/notification" });
});
it("認証以外の接続エラーや認証情報を含まない旧形式のエラーは元の文言を残す", () => {
  const message = "provider unavailable";
  for (const codexErrorInfo of [
    undefined,
    null,
    { httpConnectionFailed: { httpStatusCode: 503 } },
  ]) {
    const error = { message, codexErrorInfo };
    const warning = decodeMessage(
      JSON.stringify({ method: "error", params: { error } }),
    );
    const completed = decodeMessage(
      JSON.stringify({
        method: "turn/completed",
        params: { turn: { id: "turn", status: "failed", error } },
      }),
    );
    expect(warning.params?.error).toEqual({ message });
    expect(completed.params?.turn?.error).toEqual({ message });
  }
});
it("承認に必要な情報を表示する前に入れ子の深さを制限する", () => {
  let context: unknown = false;
  for (let depth = 0; depth < 100; depth++) context = [context];
  expect(() => decodeMessage(request(command, { context }))).toThrow(
    DecodeError,
  );
});
it("非表示のツール引数は解釈せず、表示するパッチのサイズを制限する", () => {
  let nested: unknown = true;
  for (let level = 0; level < 36; level++) nested = [nested];
  const message = (item: object) =>
    JSON.stringify({
      method: "item/started",
      params: { threadId: "t", turnId: "u", item: { id: "i", ...item } },
    });
  const call = decodeMessage(
    message({
      type: "dynamicToolCall",
      tool: "format",
      arguments: nested,
      status: "inProgress",
    }),
  );
  expect(call.params?.item?.tool).toBe("format");
  expect(() =>
    decodeMessage(
      message({
        type: "fileChange",
        changes: [{ path: "a", diff: "x", nested }],
      }),
    ),
  ).toThrow(DecodeError);
});

it.each([
  "item/agentMessage/delta",
  "item/fileChange/patchUpdated",
  "item/started",
  "item/completed",
  "turn/completed",
  "serverRequest/resolved",
])("結果の表示や要求の撤回に必要な情報がない通知を拒否する %s", (method) => {
  expect(() =>
    decodeMessage(
      JSON.stringify({ method, params: { threadId: "t", turnId: "u" } }),
    ),
  ).toThrow(DecodeError);
});

it("権限の詳細を受け取っていない要求を許可の候補にしない", () => {
  expect(() => decodeMessage(request(permission, {}))).toThrow(DecodeError);
});

it.each(["1e900", '"\\ud800"'])(
  "表示した値と返信で使う値が食い違う承認の詳細を拒否する %s",
  (value) => {
    expect(() =>
      decodeMessage(
        `{"id":0,"method":"${command}","params":{"threadId":"t","turnId":"u","context":{"value":${value}}}}`,
      ),
    ).toThrow(DecodeError);
  },
);
