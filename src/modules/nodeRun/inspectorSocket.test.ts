import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { MessageChannel } from "node:worker_threads";
import { once } from "node:events";
import { afterAll, afterEach, expect, it, vi } from "vitest";

const { port1: client, port2: worker } = new MessageChannel();
let endpoint: unknown;
vi.mock("node:worker_threads", async (load) => ({
  ...(await load<typeof import("node:worker_threads")>()),
  get workerData() {
    return endpoint;
  },
  get parentPort() {
    return worker;
  },
}));

class Inspector extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  send = vi.fn();
  readonly url: URL;
  constructor(url: URL) {
    super();
    this.url = url;
  }
}
afterAll(() => {
  client.close();
  worker.close();
});
afterEach(() => {
  worker.removeAllListeners();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([undefined, "wss://127.0.0.1:9229/a", "ws://example.test/a"])(
  "接続先 %s ではデバッガーを開かない",
  async (address) => {
    endpoint = address;
    const connect = vi.fn();
    vi.stubGlobal("WebSocket", connect);
    await expect(import("./inspectorSocket.ts")).rejects.toThrow(
      errorWithMessage("ローカル Inspector"),
    );
    expect(connect).not.toHaveBeenCalled();
  },
);

it("接続前の命令は保留せず、接続後の文字列だけを双方向に渡し、切断を通知する", async () => {
  endpoint = "ws://127.0.0.1:9230/session";
  const connect = vi.fn(Inspector);
  vi.stubGlobal("WebSocket", connect);
  await import("./inspectorSocket.ts");
  const socket = connect.mock.instances[0];
  expect(socket.url.href).toBe(endpoint);
  async function send(data: unknown) {
    const delivered = once(worker, "message");
    client.postMessage(data);
    await delivered;
  }
  await send("古い要求");
  socket.readyState = Inspector.OPEN;
  const opened = once(client, "message");
  socket.dispatchEvent(new Event("open"));
  expect(await opened).toEqual([{ kind: "open" }]);
  await send(0);
  await send("次の要求");
  expect(socket.send.mock.calls).toEqual([["次の要求"]]);
  const response = once(client, "message");
  socket.dispatchEvent(
    new MessageEvent("message", { data: new Uint8Array([1]) }),
  );
  socket.dispatchEvent(new MessageEvent("message", { data: "停止中" }));
  expect(await response).toEqual([{ kind: "message", data: "停止中" }]);
  const closed = once(client, "message");
  socket.dispatchEvent(new Event("close"));
  expect(await closed).toEqual([{ kind: "closed" }]);
});
