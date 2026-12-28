import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import { StdioLanguageServer } from "./transport.ts";

async function peer(context: TestContext, handlers: string) {
  const directory = await mkdtemp(join(tmpdir(), "grove-lsp-transport-"));
  const notifications: [string, unknown][] = [];
  const ended = vi.fn();
  const program = String.raw`
    function send(message) {
      const payload = JSON.stringify({ jsonrpc: "2.0", ...message });
      process.stdout.write("Content-Length: " + Buffer.byteLength(payload) + "\r\n\r\n" + payload);
    }
    async function* messages() {
      let pending = Buffer.alloc(0);
      let bodyStart = 0;
      let bodyEnd = 0;
      for await (const chunk of process.stdin) {
        pending = Buffer.concat([pending, chunk]);
        while (pending.length) {
          if (!bodyStart) {
            const end = pending.indexOf("\r\n\r\n");
            if (end < 0) break;
            bodyStart = end + 4;
            bodyEnd = bodyStart + Number(pending.subarray(0, end).toString("ascii").split(": ")[1]);
          }
          if (pending.length < bodyEnd) break;
          const message = JSON.parse(pending.toString("utf8", bodyStart, bodyEnd));
          pending = pending.subarray(bodyEnd);
          bodyStart = 0;
          yield message;
        }
      }
    }
    async function run() {
      for await (const message of messages()) {
        if (message.method === "exit") return;
        if (message.method === "shutdown") send({ id: message.id, result: null });
        else { ${handlers} }
      }
    }
    run();
  `;
  const connection = new StdioLanguageServer(
    directory,
    {
      executable: process.execPath,
      args: ["-e", program],
      language: "plain",
      suffix: ".txt",
    },
    (method, params) => notifications.push([method, params]),
    ended,
  );
  context.onTestFinished(async () => {
    await connection.stop(false);
    await rm(directory, { recursive: true, force: true });
  });
  return { connection, notifications, ended };
}

test("要求のエラー、取消、時間切れのあとも他の応答を受信できる", async (context) => {
  const { connection, notifications, ended } = await peer(
    context,
    `
    if (message.method === "normal") send({ id: message.id, result: message.params });
    if (message.method === "error") send({ id: message.id, error: { code: -32603, message: "diagnostic failed" } });
    if (message.method === "wait") send({ method: "waiting", params: { id: message.id } });
    if (message.method === "$/cancelRequest") send({ method: "cancelled", params: message.params });
  `,
  );
  await expect(connection.request("normal", { text: "日🌱" })).resolves.toEqual(
    { text: "日🌱" },
  );
  await expect(connection.request("error")).rejects.toMatchObject({
    reason: "request",
  });
  const cancellation = new AbortController();
  const pending = connection.request("wait", {}, cancellation.signal);
  const settled = Promise.allSettled([pending]);
  await vi.waitFor(() =>
    expect(notifications).toEqual([["waiting", { id: 3 }]]),
  );
  cancellation.abort();
  expect(await settled).toEqual([
    {
      status: "rejected",
      reason: expect.objectContaining({ reason: "request" }),
    },
  ]);
  await expect(
    connection.request("wait", {}, undefined, 50),
  ).rejects.toMatchObject({ reason: "timeout" });
  await vi.waitFor(() =>
    expect(notifications).toEqual([
      ["waiting", { id: 3 }],
      ["cancelled", { id: 3 }],
      ["waiting", { id: 4 }],
      ["cancelled", { id: 4 }],
    ]),
  );
  await expect(connection.request("normal", { text: "next" })).resolves.toEqual(
    { text: "next" },
  );
  expect(ended).not.toHaveBeenCalled();
  await connection.stop(true);
});

test("不正な応答で通信が切れたときは待機中のすべての要求を失敗させる", async (context) => {
  const { connection, ended } = await peer(
    context,
    `
    if (message.method === "bad") send({ id: message.id, result: null, error: { code: -32603, message: "wrong" } });
  `,
  );
  const first = connection.request("wait");
  const second = connection.request("bad");
  await expect(Promise.allSettled([first, second])).resolves.toEqual([
    {
      status: "rejected",
      reason: expect.objectContaining({ reason: "protocol" }),
    },
    {
      status: "rejected",
      reason: expect.objectContaining({ reason: "protocol" }),
    },
  ]);
  expect(ended).toHaveBeenCalledExactlyOnceWith("protocol");
  await expect(connection.request("retry")).rejects.toMatchObject({
    reason: "protocol",
  });
});

test("サーバーが要求した未対応の操作にエラーを返しても接続は続く", async (context) => {
  const { connection, notifications } = await peer(
    context,
    `
    if (message.method === "probe") send({ id: "open", method: "window/showDocument", params: {uri: "file:///example.txt"} });
    if (message.id === "open") send({ method: "refused", params: message.error });
    if (message.method === "normal") send({ id: message.id, result: true });
  `,
  );
  connection.notify("probe");
  await vi.waitFor(() =>
    expect(notifications).toEqual([
      ["refused", { code: -32601, message: "Method not supported by Grove" }],
    ]),
  );
  await expect(connection.request("normal")).resolves.toBe(true);
});
