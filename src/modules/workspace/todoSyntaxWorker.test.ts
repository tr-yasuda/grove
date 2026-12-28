import { once } from "node:events";
import { MessageChannel } from "node:worker_threads";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { TodoSyntaxRequest } from "./todoSyntaxWorker.ts";

const { port1: client, port2: worker } = new MessageChannel();
vi.mock("node:worker_threads", async (original) => ({
  ...(await original<typeof import("node:worker_threads")>()),
  get parentPort() {
    return worker;
  },
}));

beforeAll(async () => {
  await import("./todoSyntaxWorker.ts");
});
afterAll(() => {
  client.close();
  worker.close();
});

async function scan(request: TodoSyntaxRequest) {
  const reply = once(client, "message");
  client.postMessage(request);
  return (await reply)[0];
}

it("JSX の文字列と本文を除き、同じコメントの2つの指摘を個別に絞り込める", async () => {
  const content =
    'const view = <p title="TODO">FIXME</p>;\r\n/* 🌱 todo 初期化 FIXME Retry */';
  const source = { path: "view.tsx", content };
  const initialize = { text: "todo", offset: content.indexOf("todo") };
  const retry = { text: "FIXME", offset: content.lastIndexOf("FIXME") };
  expect(await scan({ ...source, marker: "all", filter: "" })).toEqual([
    initialize,
    retry,
  ]);
  expect(await scan({ ...source, marker: "all", filter: "retry" })).toEqual([
    retry,
  ]);
  expect(await scan({ ...source, marker: "TODO", filter: "初期化" })).toEqual([
    initialize,
  ]);
  expect(await scan({ ...source, marker: "FIXME", filter: "初期化" })).toEqual(
    [],
  );
});

it("解析失敗と該当なしを区別し、失敗後も次の問い合わせに応答する", async () => {
  const request = { path: "x.js", marker: "all", filter: "" } as const;
  expect(await scan({ ...request, content: "const = ; // TODO" })).toBeNull();
  expect(await scan({ ...request, content: "// TODOs, NOTFIXME" })).toEqual([]);
  expect(await scan({ ...request, content: "// TODO 復旧" })).toEqual([
    { text: "TODO", offset: 3 },
  ]);
});
