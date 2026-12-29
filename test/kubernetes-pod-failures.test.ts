import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { ApproveKubernetes } from "../src/modules/kubernetes/contracts.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import {
  fixtureKubernetes,
  fixturePod,
  fixturePodPath,
} from "./fixtures/kubernetesApi.ts";

async function withCluster(
  approve: ApproveKubernetes | undefined,
  setup: (env: {
    service: Service;
    target: {
      server: string;
      ca: string;
      token: string;
      namespace: string;
      pod: string;
    };
    load: (request: IncomingMessage, response: ServerResponse) => void;
    requests: URL[];
    setHandler: (
      handler: (request: IncomingMessage, response: ServerResponse) => void,
    ) => void;
  }) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), "grove-kubernetes-cases-"));
  const service = new Service(
    join(root, "profile.sqlite"),
    () => {},
    undefined,
    approve,
  );
  for (const id of ["orders", "ledger"]) {
    service.store.add({
      id,
      name: id,
      cwd: join(root, id),
      repo: root,
      base: "main",
      state: "ready",
      archived: 0,
    });
  }
  const requests: URL[] = [];
  const load = (_: IncomingMessage, res: ServerResponse) =>
    res.end(JSON.stringify(fixturePod));
  let handle: (request: IncomingMessage, response: ServerResponse) => void =
    load;
  const api = await fixtureKubernetes(root, (req, res) => {
    requests.push(new URL(req.url ?? "", "https://fixture.invalid"));
    handle(req, res);
  });
  try {
    await setup({
      service,
      target: {
        server: api.server,
        ca: api.ca,
        token: "",
        namespace: "payments",
        pod: "receipts-7",
      },
      load,
      requests,
      setHandler: (change) => {
        handle = change;
      },
    });
  } finally {
    await api.close();
    await service.shutdown();
    service.store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("接続先と CA が不正な場合は承認を出さず、安全な URL のみを確認する", async () => {
  const approve = vi.fn<ApproveKubernetes>().mockResolvedValue(true);
  await withCluster(approve, async ({ service, target, requests }) => {
    const bad = [
      "http://127.0.0.1",
      "https://user@127.0.0.1",
      "https://127.0.0.1?next=1",
      "https://127.0.0.1/#pod",
      "https://127.0.0.1/proxy/../other",
      "https://127.0.0.1:0",
      "://invalid",
    ];
    for (const server of bad) {
      await expect(
        service.api.kubernetesPodStatus("orders", randomUUID(), {
          ...target,
          server,
        }),
      ).resolves.toEqual({ kind: "target" });
    }
    for (const ca of [
      "missing",
      "---PRIVATE KEY---\n" + target.ca,
      "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----",
      "-----BEGIN CERTIFICATE-----\n" + "\n".repeat(65_000) + "bad",
    ]) {
      await expect(
        service.api.kubernetesPodStatus("orders", randomUUID(), {
          ...target,
          ca,
        }),
      ).resolves.toEqual({ kind: "certificate" });
    }
    expect(approve).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    const server = target.server + "/services/team/";
    expect(
      (
        await service.api.kubernetesPodStatus("orders", randomUUID(), {
          ...target,
          server,
        })
      ).kind,
    ).toBe("success");
    expect(approve).toHaveBeenCalledWith(
      expect.objectContaining({
        server: target.server + "/services/team",
        auth: "anonymous",
      }),
      expect.any(AbortSignal),
    );
    expect(requests.map((url) => url.pathname)).toEqual([
      "/services/team" + fixturePodPath,
    ]);
  });
});

test("認証・権限・対象・API の拒否を区別し、リダイレクト先へ要求を送らない", async () => {
  await withCluster(
    async () => true,
    async ({ service, target, requests, setHandler }) => {
      for (const [status, kind] of [
        [302, "redirect"],
        [401, "authentication"],
        [403, "permission"],
        [404, "missing"],
        [400, "unavailable"],
        [502, "http"],
      ] as const) {
        setHandler((req, res) => {
          if (req.url === "/redirected") return res.end("unexpected");
          res
            .writeHead(status, { location: target.server + "/redirected" })
            .end("raw credential from fixture");
        });
        await expect(
          service.api.kubernetesPodStatus("orders", randomUUID(), target),
        ).resolves.toEqual({ kind });
      }
      await expect(
        service.api.kubernetesPodStatus("orders", randomUUID(), {
          ...target,
          ca: "",
        }),
      ).resolves.toEqual({ kind: "connection" });
      expect(requests.map((url) => url.pathname)).toEqual(
        Array.from({ length: 6 }, () => fixturePodPath),
      );
    },
  );
});

test("破損した応答・別 Pod の情報・大き過ぎる状態を拒み、未起動のコンテナも表示する", async () => {
  await withCluster(
    async () => true,
    async ({ service, target, setHandler }) => {
      for (const content of [
        "[",
        JSON.stringify({ ...fixturePod, kind: "List" }),
        JSON.stringify({
          ...fixturePod,
          metadata: { ...fixturePod.metadata, namespace: "ledger" },
        }),
        JSON.stringify({
          ...fixturePod,
          metadata: { ...fixturePod.metadata, name: "different-pod" },
        }),
        "x".repeat(1024 * 1024 + 1),
      ]) {
        setHandler((_, response) => response.end(content));
        await expect(
          service.api.kubernetesPodStatus("orders", randomUUID(), target),
        ).resolves.toEqual({ kind: "response" });
      }
      setHandler((_, response) =>
        response.end(JSON.stringify({ ...fixturePod, status: undefined })),
      );
      await expect(
        service.api.kubernetesPodStatus("orders", randomUUID(), target),
      ).resolves.toMatchObject({
        kind: "success",
        value: {
          phase: "Unknown",
          containers: [
            { name: "api", state: "unknown" },
            { name: "metrics" },
            { name: "migrate" },
            { name: "debugger" },
          ],
        },
      });
    },
  );
});

test("サーバーが行数とバイト数を超えて返した場合にも表示量を制限する", async () => {
  await withCluster(
    async () => true,
    async ({ service, target, setHandler, load }) => {
      const read = () =>
        service.api.kubernetesPodLogs("orders", randomUUID(), target, {
          uid: fixturePod.metadata.uid,
          container: "api",
          kind: "default",
        });
      for (const [body, expected, limited] of [
        ["", "", false],
        [
          Array.from({ length: 503 }, (_, index) => `${index}\n`).join(""),
          Array.from({ length: 500 }, (_, index) => `${index + 3}\n`).join(""),
          true,
        ],
        [
          "x".repeat(1024 * 1024 - 1) + "会" + "over",
          "x".repeat(1024 * 1024 - 1),
          true,
        ],
      ] as const) {
        setHandler((request, response) => {
          if (request.url?.startsWith(fixturePodPath + "/log?")) {
            response.setHeader("content-type", "text/plain; charset=utf-8");
            response.end(body);
          } else load(request, response);
        });
        await expect(read()).resolves.toEqual({
          kind: "success",
          value: { text: expected, limited },
        });
      }
      const exactLimit = Buffer.from(
        "x".repeat(1024 * 1024 - 1) + "会",
      ).subarray(0, 1024 * 1024);
      setHandler((request, response) => {
        if (request.url?.startsWith(fixturePodPath + "/log?")) {
          response.setHeader("content-type", "text/plain");
          response.end(exactLimit);
        } else load(request, response);
      });
      const boundary = await read();
      if (boundary.kind !== "success")
        throw Error(
          `上限付近のログを取得できませんでした（${boundary.kind}）。`,
        );
      expect(boundary.value.text).toHaveLength(1024 * 1024 - 1);
      expect(boundary.value.text.at(-1)).toBe("x");
      expect(boundary.value.limited).toBe(true);
      const absent = await service.api.kubernetesPodLogs(
        "orders",
        randomUUID(),
        target,
        {
          uid: fixturePod.metadata.uid,
          container: "unknown-container",
          kind: "previous",
        },
      );
      expect(absent).toEqual({ kind: "container" });
    },
  );
});

test("別の要求では中断せず、対象の中断または期限切れでソケットを閉じる", async () => {
  await withCluster(
    async () => true,
    async ({ service, target, setHandler }) => {
      for (const ending of ["cancelled", "timeout"] as const) {
        const connected = deferred<void>();
        const closed = deferred<void>();
        setHandler((_, response) => {
          response.on("close", () => closed.resolve());
          response.write("unfinished");
          connected.resolve();
        });
        const deadline = new AbortController();
        const clocks = vi
          .spyOn(AbortSignal, "timeout")
          .mockReturnValueOnce(new AbortController().signal)
          .mockReturnValueOnce(deadline.signal);
        try {
          const id = randomUUID();
          const result = service.api.kubernetesPodStatus("orders", id, target);
          await connected.promise;
          service.api.kubernetesCancel("ledger", id);
          service.api.kubernetesCancel("orders", randomUUID());
          await expect(
            service.api.kubernetesPodStatus("orders", randomUUID(), target),
          ).resolves.toEqual({ kind: "busy" });
          if (ending === "cancelled")
            service.api.kubernetesCancel("orders", id);
          else deadline.abort();
          await expect(result).resolves.toEqual({ kind: ending });
          await closed.promise;
        } finally {
          clocks.mockRestore();
        }
      }
    },
  );
});

test("拒否・アーカイブ・終了後は API サーバーへ送らない", async () => {
  await withCluster(undefined, async ({ service, target, requests }) => {
    const read = () =>
      service.api.kubernetesPodStatus("orders", randomUUID(), target);
    await expect(read()).resolves.toEqual({ kind: "denied" });
    service.api.archive("orders", true);
    await expect(read()).resolves.toEqual({ kind: "inactive" });
    service.api.archive("orders", false);
    await service.shutdown();
    await expect(read()).resolves.toEqual({ kind: "inactive" });
    expect(requests).toEqual([]);
  });
});

test("再起動回数が同じでも、現在または直前のコンテナ ID が変わったログを表示しない", async () => {
  await withCluster(
    async () => true,
    async ({ service, target, setHandler }) => {
      for (const changed of ["default", "previous"] as const) {
        let afterLog = false;
        setHandler((request, response) => {
          if (request.url?.startsWith(fixturePodPath + "/log?")) {
            afterLog = true;
            response.setHeader("content-type", "text/plain");
            response.end("別のコンテナ世代のログ");
          } else {
            const containerStatus = {
              ...fixturePod.status.containerStatuses[0],
              containerID:
                afterLog && changed === "default"
                  ? "containerd://new-current"
                  : "containerd://current",
              lastState: {
                terminated: {
                  containerID:
                    afterLog && changed === "previous"
                      ? "containerd://new-previous"
                      : "containerd://previous",
                },
              },
            };
            response.end(
              JSON.stringify({
                ...fixturePod,
                status: {
                  ...fixturePod.status,
                  containerStatuses: [containerStatus],
                },
              }),
            );
          }
        });
        await expect(
          service.api.kubernetesPodLogs("orders", randomUUID(), target, {
            uid: fixturePod.metadata.uid,
            container: "api",
            kind: changed,
          }),
        ).resolves.toEqual({ kind: "changed" });
      }
    },
  );
});

test("HTTP 200 のプロキシのログイン画面や型のない本文を Pod ログに表示しない", async () => {
  await withCluster(
    async () => true,
    async ({ service, target, setHandler, load, requests }) => {
      for (const contentType of ["text/html; charset=UTF-8", undefined]) {
        const prior = requests.length;
        setHandler((request, response) => {
          if (request.url?.startsWith(fixturePodPath + "/log?")) {
            if (contentType) response.setHeader("content-type", contentType);
            response.end("<html>Sign in to the synthetic proxy</html>");
          } else {
            load(request, response);
          }
        });
        const result = await service.api.kubernetesPodLogs(
          "orders",
          randomUUID(),
          target,
          {
            uid: fixturePod.metadata.uid,
            container: "api",
            kind: "default",
          },
        );
        expect(result).toEqual({ kind: "logResponse" });
        expect(requests.slice(prior).map((path) => path.pathname)).toEqual([
          fixturePodPath,
          fixturePodPath + "/log",
        ]);
      }
    },
  );
});
