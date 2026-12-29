import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test("HTML のコントローラー名から IPC を通してセッション内の登録行を開く", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-angularjs-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const source = '<main ng-controller="OrderController as order"></main>';
  const script =
    '// 注文\n  angular.module("orders").controller("OrderController", Order);\n';
  try {
    await mkdir(repository);
    await writeFile(join(repository, "index.html"), source);
    await writeFile(join(repository, "orders.js"), script);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "注文の画面");
    const { id } = await service.api.create(repository, "注文");
    const handlers = {
      ...service.api,
      choose: async () => undefined,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "",
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    const query = {
      path: "index.html",
      version: fileTextVersion(source),
      source,
      cursor: source.indexOf("OrderController") + 1,
    };
    const request = randomUUID();
    const cancelled = dispatchDesktopRequest(
      handlers,
      "findAngularJsControllers",
      [id, request, query],
    );
    dispatchDesktopRequest(handlers, "cancelAngularJsControllerSearch", [
      id,
      request,
    ]);
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    const inWorkerRequest = randomUUID();
    const missingQuery = {
      ...query,
      source: source.replace("OrderController", "UnknownController"),
    };
    const postMessage = Worker.prototype.postMessage;
    let workerExited = false;
    const workerPost = vi
      .spyOn(Worker.prototype, "postMessage")
      .mockImplementation(function (this: Worker, ...message) {
        postMessage.apply(this, message);
        if (message[0]?.kind !== "script") return;
        workerPost.mockRestore();
        this.once("exit", () => {
          workerExited = true;
        });
        dispatchDesktopRequest(handlers, "cancelAngularJsControllerSearch", [
          id,
          inWorkerRequest,
        ]);
      });
    try {
      await expect(
        dispatchDesktopRequest(handlers, "findAngularJsControllers", [
          id,
          inWorkerRequest,
          missingQuery,
        ]),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(workerExited).toBe(true);
    } finally {
      workerPost.mockRestore();
    }
    const nextRequest = randomUUID();
    const found = dispatchDesktopRequest(handlers, "findAngularJsControllers", [
      id,
      nextRequest,
      query,
    ]);
    dispatchDesktopRequest(handlers, "cancelAngularJsControllerSearch", [
      id,
      request,
    ]);
    const result = await found;
    expect(result).toEqual({
      kind: "matches",
      controller: "OrderController",
      incomplete: false,
      locations: [
        {
          session: id,
          path: "orders.js",
          line: 2,
          column: 3,
          version: fileTextVersion(script),
          sourceFile: { path: "index.html", version: fileTextVersion(source) },
        },
      ],
    });
    expect(
      await dispatchDesktopRequest(handlers, "readWorktreeLocation", [
        result.locations[0],
        true,
      ]),
    ).toEqual({ content: script });
    const inline = `<script type="text/ng-template" id="orders.html">
<tr ng-controller="OrderController"><td>注文</td></tr>
</script>`;
    expect(
      await dispatchDesktopRequest(handlers, "findAngularJsControllers", [
        id,
        randomUUID(),
        {
          ...query,
          source: inline,
          cursor: inline.indexOf("OrderController") + 1,
        },
      ]),
    ).toEqual(result);
    const checkout = service.store.get(id).cwd;
    await writeFile(
      join(checkout, "deep.js"),
      "(".repeat(4096) + "1" + ")".repeat(4096),
    );
    expect(
      await dispatchDesktopRequest(handlers, "findAngularJsControllers", [
        id,
        randomUUID(),
        query,
      ]),
    ).toEqual({ ...result, incomplete: true });
    await writeFile(join(checkout, "index.html"), source + " ");
    expect(
      await dispatchDesktopRequest(handlers, "readWorktreeLocation", [
        result.locations[0],
        true,
      ]),
    ).toBeUndefined();
  } finally {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
});
