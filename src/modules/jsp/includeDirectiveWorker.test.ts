import { once } from "node:events";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { expect, test, vi } from "vitest";

let workerPort: MessagePort;
let request: { path: string; source: string; cursor: number };
vi.mock("node:worker_threads", async (load) => ({
  ...(await load<typeof import("node:worker_threads")>()),
  get parentPort() {
    return workerPort;
  },
  get workerData() {
    return request;
  },
}));

test.each([
  {
    path: "src/main/webapp/page.jsp",
    source: '<%@ include file="header.jspf" %>',
    expected: { kind: "found", value: "header.jspf" },
  },
  {
    path: "src/main/webapp/page.jspx",
    source:
      '<x:directive.include xmlns:x="http://java.sun.com/JSP/Page" file="header.jspf">\n</x:directive.include>',
    expected: { kind: "found", value: "header.jspf" },
  },
  {
    path: "src/main/webapp/page.jspx",
    source:
      '<x:directive.include xmlns:x="http://java.sun.com/JSP/Page" file="header.jspf">',
    expected: { kind: "unsupportedMarkup" },
  },
])(
  "Worker が JSP include の解析結果を返す（$expected.kind）",
  async ({ path, source, expected }) => {
    vi.resetModules();
    const { port1: client, port2: server } = new MessageChannel();
    workerPort = server;
    request = { path, source, cursor: source.indexOf("header.jspf") };
    try {
      const result = once(client, "message");
      await import("./includeDirectiveWorker.ts");
      await expect(result).resolves.toEqual([expected]);
    } finally {
      client.close();
      server.close();
    }
  },
);
