import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { expect, onTestFinished, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { fileTextVersion } from "../editor/location.ts";

let workerPort: MessagePort | undefined;
let replaceWorker: (new () => InterruptedWorker) | undefined;
class InterruptedWorker extends EventEmitter {
  readonly terminate = vi.fn(async () => 0);
}
let request: { path: string; source: string; cursor: number };
vi.mock("node:worker_threads", async (load) => {
  const threads = await load<typeof import("node:worker_threads")>();
  return {
    ...threads,
    get Worker() {
      return replaceWorker ?? threads.Worker;
    },
    get parentPort() {
      return workerPort;
    },
    get workerData() {
      return request;
    },
  };
});

test.each([
  {
    path: "src/main/webapp/page.jsp",
    source: '<%@ include file="header.jspf" %>',
    expected: { kind: "found", value: "header.jspf", attribute: "file" },
  },
  {
    path: "src/main/webapp/page.jspx",
    source:
      '<x:directive.include xmlns:x="http://java.sun.com/JSP/Page" file="header.jspf">\n</x:directive.include>',
    expected: { kind: "found", value: "header.jspf", attribute: "file" },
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
      await import("./referenceWorker.ts");
      await expect(result).resolves.toEqual([expected]);
    } finally {
      client.close();
      server.close();
    }
  },
);

test("JSP 解析のエントリーポイントを Worker の外から実行すると拒否する", async () => {
  vi.resetModules();
  workerPort = undefined;
  await expect(import("./referenceWorker.ts")).rejects.toThrow(
    "JSP の構文は Worker で調べてください。",
  );
});

test.each(["exit", "error", "timeout", "cancel"] as const)(
  "候補を返す前に Worker の解析が %s で終了したとき、結果を確定せずに Worker を終了する",
  async (failure) => {
    const checkout = await mkdtemp(join(tmpdir(), "grove-test-jsp-worker-"));
    const parsingStarted = deferred<InterruptedWorker>();
    const deadline = new AbortController();
    const caller = new AbortController();
    const source = '<%@ include file="fragment.jspf" %>';
    const webapp = "src/main/webapp";
    vi.resetModules();
    replaceWorker = class extends InterruptedWorker {
      constructor() {
        super();
        parsingStarted.resolve(this);
      }
    };
    const clock = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(deadline.signal);
    onTestFinished(async () => {
      caller.abort();
      clock.mockRestore();
      replaceWorker = undefined;
      await rm(checkout, { recursive: true, force: true });
    });
    await mkdir(join(checkout, webapp), { recursive: true });
    await writeFile(join(checkout, webapp, "index.jsp"), source);
    await writeFile(join(checkout, webapp, "fragment.jspf"), "移動先");
    const { findJspInclude } = await import("./includeNavigation.ts");
    const resolving = findJspInclude(
      checkout,
      `${webapp}/index.jsp`,
      fileTextVersion(source),
      1,
      source.indexOf("fragment.jspf") + 1,
      caller.signal,
    );
    const worker = await Promise.race([
      parsingStarted.promise,
      resolving.then((result) => {
        throw Error(`解析開始前に検索が終了しました（${result.kind}）。`);
      }),
    ]);
    const cancellation = Symbol("利用者が検索を閉じました。");
    if (failure === "exit") worker.emit("exit", 1);
    if (failure === "error") worker.emit("error", Error("解析中のエラー"));
    if (failure === "timeout") deadline.abort();
    if (failure === "cancel") caller.abort(cancellation);

    const [result] = await Promise.allSettled([resolving]);
    expect(result).toStrictEqual(
      failure === "cancel"
        ? { status: "rejected", reason: cancellation }
        : {
            status: "fulfilled",
            value: { kind: failure === "timeout" ? "timeout" : "unreadable" },
          },
    );
    expect(worker.terminate).toHaveBeenCalledOnce();
  },
);
