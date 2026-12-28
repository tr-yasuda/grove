import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel } from "node:worker_threads";
import { expect, test, vi } from "vitest";
import { fileTextVersion } from "../editor/location.ts";
import type { ThymeleafFragmentRequest } from "./fragmentTask.ts";

const { port1: client, port2: worker } = new MessageChannel();
vi.mock("node:worker_threads", async (load) => ({
  ...(await load<typeof import("node:worker_threads")>()),
  get parentPort() {
    return worker;
  },
}));

test("Worker は受け取った参照元と版から宣言ファイルと属性位置を一度返す", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-thymeleaf-worker-"));
  try {
    const root = "src/main/resources/templates";
    const source = '<div th:replace="~{header :: nav}">参照元</div>';
    await mkdir(join(cwd, root), { recursive: true });
    await writeFile(join(cwd, root, "usage.html"), source);
    await writeFile(
      join(cwd, root, "header.html"),
      '<nav th:fragment="nav">移動先</nav>',
    );
    await import("./fragmentWorker.ts");
    const response = once(client, "message");
    client.postMessage({
      cwd,
      session: "session",
      path: `${root}/usage.html`,
      version: fileTextVersion(source),
      line: 1,
      column: 20,
    } satisfies ThymeleafFragmentRequest);
    expect((await response)[0]).toMatchObject({
      kind: "found",
      name: "nav",
      location: { path: `${root}/header.html`, line: 1, column: 6 },
    });
  } finally {
    client.close();
    worker.close();
    await rm(cwd, { recursive: true, force: true });
  }
});
