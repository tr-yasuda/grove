import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import {
  analyzeConfiguredProject,
  createSymbolProjectRunner,
  untilAbort,
} from "./symbolProjectClient.ts";
import type {
  SymbolProjectRequest,
  SymbolProjectResult,
  SymbolRead,
  SymbolReadReply,
  SymbolWorkerJob,
  SymbolWorkerMessage,
} from "./symbolProjectProtocol.ts";

const workerTransport = vi.hoisted(() => ({
  post: vi.fn<
    (job: SymbolWorkerJob, fail: (message: string) => void) => void
  >(),
  instances: [] as Array<{ terminate: () => void }>,
}));
vi.mock("./symbolProject.worker.ts?worker", () => ({
  default: class {
    onerror?: (event: Pick<ErrorEvent, "message">) => void;
    terminate = vi.fn();
    constructor() {
      workerTransport.instances.push(this);
    }
    postMessage(job: SymbolWorkerJob, transfer: Transferable[]) {
      workerTransport.post(structuredClone(job, { transfer }), (message) =>
        this.onerror?.({ message }),
      );
    }
  },
}));

const invoke =
  vi.fn<
    (method: string, session: string, path: string) => Promise<SymbolReadReply>
  >();
const readSource = vi.fn<(path: string) => Promise<SymbolReadReply>>();
const ports = new Set<MessagePort>();
const runners = new Set<ReturnType<typeof createSymbolProjectRunner>>();
const diagnostics: SymbolProjectResult = {
  status: "diagnostics",
  versions: [{ path: "app/tsconfig.json", version: "config-v1" }],
  sources: [],
  missingSources: [],
  diagnostics: [],
};
const request = {
  path: "app/src/main.ts",
  files: ["app/src/main.ts", "app/src/helper.ts"],
  conflictingPaths: new Set<string>(),
  text: "export const label = 'draft';",
  lookup: "diagnostics",
} satisfies SymbolProjectRequest;

beforeEach(() => {
  vi.stubGlobal("window", { grove: { invoke } });
  invoke.mockImplementation(async (_method, _session, path) =>
    path === "app/tsconfig.json"
      ? { status: "file", content: "{}", version: "config-v1" }
      : { status: "missing" },
  );
  readSource.mockResolvedValue({ status: "missing" });
});

afterEach(() => {
  for (const runner of runners) runner.reset();
  for (const port of ports) port.close();
  runners.clear();
  ports.clear();
  workerTransport.instances.length = 0;
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function send(port: MessagePort, message: SymbolWorkerMessage) {
  ports.add(port);
  port.postMessage(message);
}

function workerRead(port: MessagePort, request: SymbolRead) {
  return new Promise<SymbolReadReply>((resolve) => {
    port.onmessage = (event: MessageEvent<SymbolReadReply>) =>
      resolve(event.data);
    send(port, request);
  });
}

it("最寄りの設定を再読込せず、Worker に設定と作業ツリーの依存先を返す", async () => {
  const sourceReply = {
    status: "file",
    content: "export const helper = 1;",
  } as const;
  readSource.mockResolvedValueOnce(sourceReply);
  const replies = deferred<SymbolReadReply[]>();
  workerTransport.post.mockImplementationOnce(async ({ port }) => {
    replies.resolve([
      await workerRead(port, { kind: "config", path: "app/src/tsconfig.json" }),
      await workerRead(port, { kind: "config", path: "app/tsconfig.json" }),
      await workerRead(port, { kind: "package", path: "app/package.json" }),
      await workerRead(port, { kind: "source", path: "app/src/helper.ts" }),
    ]);
    send(port, { kind: "result", result: diagnostics });
  });
  const result = await analyzeConfiguredProject(
    "worktree-a",
    request,
    new AbortController().signal,
    readSource,
  );
  expect(result).toEqual(diagnostics);
  expect(await replies.promise).toEqual([
    { status: "missing" },
    { status: "file", content: "{}", version: "config-v1" },
    { status: "missing" },
    sourceReply,
  ]);
  expect(invoke.mock.calls).toEqual([
    ["readSymbolConfig", "worktree-a", "app/src/tsconfig.json"],
    ["readSymbolConfig", "worktree-a", "app/tsconfig.json"],
    ["readSymbolConfig", "worktree-a", "app/package.json"],
  ]);
  expect(readSource).toHaveBeenCalledExactlyOnceWith("app/src/helper.ts");
  expect(workerTransport.instances[0].terminate).toHaveBeenCalledOnce();
});

it("JSX の属性候補は Worker が要求したときだけプロジェクト設定を読む", async () => {
  const result = {
    status: "jsxAttributes",
    versions: [],
    sources: [],
    missingSources: [],
    completions: [],
  } satisfies SymbolProjectResult;
  workerTransport.post.mockImplementationOnce(({ port }) =>
    send(port, { kind: "result", result }),
  );
  await expect(
    analyzeConfiguredProject(
      "worktree-a",
      {
        ...request,
        path: "app/src/Preview.tsx",
        lookup: "jsxAttributes",
        offset: 12,
      },
      new AbortController().signal,
      readSource,
    ),
  ).resolves.toEqual(result);
  expect(invoke).not.toHaveBeenCalled();
  expect(readSource).not.toHaveBeenCalled();
});

it("設定がなければ検索ルートまで不在時の版を残し、設定を読めない場合はそこで打ち切る", async () => {
  const signal = new AbortController().signal;
  invoke.mockResolvedValue({ status: "missing" });
  await expect(
    analyzeConfiguredProject("worktree-a", request, signal, readSource),
  ).resolves.toEqual({
    status: "unconfigured",
    versions: [
      { path: "app/src/tsconfig.json", version: null },
      { path: "app/tsconfig.json", version: null },
      { path: "tsconfig.json", version: null },
    ],
  });
  invoke.mockClear().mockResolvedValue({ status: "unreadable" });
  await expect(
    analyzeConfiguredProject("worktree-a", request, signal, readSource),
  ).resolves.toEqual({
    status: "invalidConfig",
    path: "app/src/tsconfig.json",
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "readSymbolConfig",
    "worktree-a",
    "app/src/tsconfig.json",
  );
  expect(workerTransport.instances).toHaveLength(0);
});

it("同じ作業先の診断では編集中の本文だけを送り、作業先を切り替えると新しい設定を読む", async () => {
  workerTransport.post.mockImplementation(({ port }) =>
    send(port, { kind: "result", result: diagnostics }),
  );
  const runner = createSymbolProjectRunner();
  runners.add(runner);
  const signal = new AbortController().signal;
  await runner.analyze("worktree-a", request, signal, readSource);
  await runner.analyze(
    "worktree-a",
    { ...request, text: "different draft" },
    signal,
    readSource,
  );
  expect(workerTransport.instances).toHaveLength(1);
  expect(workerTransport.instances[0].terminate).not.toHaveBeenCalled();
  expect(
    workerTransport.post.mock.calls.map(([job]) =>
      "request" in job ? job.request : job.text,
    ),
  ).toEqual([request, "different draft"]);
  await runner.analyze("worktree-b", request, signal, readSource);
  expect(workerTransport.instances).toHaveLength(2);
  expect(workerTransport.instances[0].terminate).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith(
    "readSymbolConfig",
    "worktree-b",
    "app/tsconfig.json",
  );
});

it("Worker が解析できなかった場合に、次の照合で必要となる設定の版を返す", async () => {
  workerTransport.post.mockImplementationOnce(({ port }) =>
    send(port, { kind: "result", result: { status: "analysisFailed" } }),
  );
  const result = await analyzeConfiguredProject(
    "worktree-a",
    request,
    new AbortController().signal,
    readSource,
  );
  expect(result).toEqual({
    status: "analysisFailed",
    versions: [
      { path: "app/src/tsconfig.json", version: null },
      { path: "app/tsconfig.json", version: "config-v1" },
    ],
  });
  expect(workerTransport.instances[0].terminate).toHaveBeenCalledOnce();
});

it("Worker の異常終了を失敗として返し、同じ Worker に再試行を送らない", async () => {
  workerTransport.post
    .mockImplementationOnce(({ port }, fail) => {
      ports.add(port);
      fail("worker exited");
    })
    .mockImplementationOnce(({ port }) =>
      send(port, { kind: "result", result: diagnostics }),
    );
  const runner = createSymbolProjectRunner();
  runners.add(runner);
  const signal = new AbortController().signal;
  await expect(
    runner.analyze("worktree-a", request, signal, readSource),
  ).rejects.toThrow(errorWithMessage("worker exited"));
  expect(workerTransport.instances[0].terminate).toHaveBeenCalledOnce();
  await expect(
    runner.analyze("worktree-a", request, signal, readSource),
  ).resolves.toEqual(diagnostics);
  expect(workerTransport.instances).toHaveLength(2);
});

it("依存先の読み込み中に中断すると、後から読めても Worker に返さない", async () => {
  const receipt = deferred<SymbolReadReply>();
  const started = deferred<void>();
  readSource.mockImplementationOnce(() => {
    started.resolve();
    return receipt.promise;
  });
  const workerReply = vi.fn();
  workerTransport.post.mockImplementationOnce(({ port }) => {
    port.onmessage = workerReply;
    send(port, { kind: "source", path: "app/src/helper.ts" });
  });
  const controller = new AbortController();
  const pending = analyzeConfiguredProject(
    "worktree-a",
    request,
    controller.signal,
    readSource,
  );
  await started.promise;
  const reason = Error("cancelled");
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  receipt.resolve({ status: "file", content: "export {};" });
  const { port1, port2 } = new MessageChannel();
  ports.add(port1);
  const advanced = new Promise<void>((resolve) => {
    port1.onmessage = () => resolve();
    port2.postMessage(null);
  });
  ports.add(port2);
  await advanced;
  expect(workerReply).not.toHaveBeenCalled();
  expect(workerTransport.instances[0].terminate).toHaveBeenCalledOnce();
});

it("開始前に中断済みの処理は、完了値を返さず中断理由を返す", async () => {
  const reason = new DOMException("closed", "AbortError");
  await expect(
    untilAbort(Promise.resolve("result"), AbortSignal.abort(reason)),
  ).rejects.toBe(reason);
});

it("深いディレクトリーで設定が見つからない場合は、上限まで確認して終了する", async () => {
  invoke.mockResolvedValue({ status: "missing" });
  const path = `${"nested/".repeat(70)}main.ts`;
  await expect(
    analyzeConfiguredProject(
      "worktree-a",
      { ...request, path },
      new AbortController().signal,
      readSource,
    ),
  ).resolves.toEqual({
    status: "invalidConfig",
    path: `${"nested/".repeat(6)}tsconfig.json`,
  });
  expect(invoke).toHaveBeenCalledTimes(64);
  expect(workerTransport.instances).toHaveLength(0);
});

it("読み込み要求が拒否されたら検索結果として返さず、Worker を終了する", async () => {
  const error = Error("依存先の読み込みに失敗しました");
  readSource.mockRejectedValueOnce(error);
  workerTransport.post.mockImplementationOnce(({ port }) =>
    send(port, { kind: "source", path: "app/src/helper.ts" }),
  );
  await expect(
    analyzeConfiguredProject(
      "worktree-a",
      request,
      new AbortController().signal,
      readSource,
    ),
  ).rejects.toBe(error);
  expect(workerTransport.instances[0].terminate).toHaveBeenCalledOnce();
});

it("定義検索の結果には Worker が解析に使用した設定の版を付ける", async () => {
  const result: SymbolProjectResult = {
    status: "complete",
    configPath: "app/tsconfig.json",
    versions: [{ path: "app/tsconfig.json", version: "config-from-worker" }],
    locations: [
      { fileName: "app/src/helper.ts", textSpan: { start: 13, length: 6 } },
    ],
    missingSources: ["app/src/missing.ts"],
    unreadable: 0,
    caseConflicts: 0,
  };
  workerTransport.post.mockImplementationOnce(({ port }) =>
    send(port, { kind: "result", result }),
  );
  await expect(
    analyzeConfiguredProject(
      "worktree-a",
      { ...request, lookup: "definition", offset: 9 },
      new AbortController().signal,
      readSource,
    ),
  ).resolves.toEqual(result);
  expect(workerTransport.instances[0].terminate).toHaveBeenCalledOnce();
});
