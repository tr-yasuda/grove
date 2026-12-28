import { once } from "node:events";
import { MessageChannel } from "node:worker_threads";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { AngularSyntaxRequest } from "./componentWorker.ts";

const { port1: clientPort, port2: workerPort } = new MessageChannel();
vi.mock("node:worker_threads", async (load) => ({
  ...(await load<typeof import("node:worker_threads")>()),
  get parentPort() {
    return workerPort;
  },
}));

beforeAll(async () => {
  await import("./componentWorker.ts");
});

afterAll(() => {
  clientPort.close();
  workerPort.close();
});

async function scan(request: AngularSyntaxRequest) {
  const reply = once(clientPort, "message");
  clientPort.postMessage(request);
  return (await reply)[0];
}

it("解析できない構文と該当なしを区別し、失敗後も次の宣言を解析する", async () => {
  const path = "src/receipt.ts";
  expect(await scan({ path, content: "const = ;" })).toBeUndefined();
  const duplicate = `import { Component } from '@angular/core';
export @Component({ templateUrl: './receipt.html' }) class Receipt {}
const duplicate = 1;
const duplicate = 2;`;
  expect(await scan({ path, content: duplicate })).toBeUndefined();
  expect(await scan({ path, content: "export class Receipt {}" })).toEqual([]);

  const content = `import { Component } from '@angular/core';
@Component({ templateUrl: './receipt.html' })
export class Receipt {}`;
  expect(await scan({ path, content })).toEqual([
    {
      name: "Receipt",
      offset: content.indexOf("class Receipt") + "class ".length,
      resources: [{ kind: "template", path: "src/receipt.html" }],
      unresolved: false,
    },
  ]);
});
