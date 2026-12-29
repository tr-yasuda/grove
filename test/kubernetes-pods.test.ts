import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import {
  fixtureKubernetes,
  fixturePod,
  fixturePodPath,
} from "./fixtures/kubernetesApi.ts";

test("接続先と Pod を確認してから HTTPS でその Pod の状態を読む", async () => {
  const root = mkdtempSync(join(tmpdir(), "grove-kubernetes-status-"));
  const requests: unknown[][] = [];
  const approvalDetails: unknown[] = [];
  const approve = async (details: unknown) => {
    approvalDetails.push(details);
    expect(requests).toEqual([]);
    return true;
  };
  const service = new Service(
    join(root, "profile.sqlite"),
    () => {},
    undefined,
    approve,
  );
  const session = {
    id: "s-receipts",
    name: "領収書の障害を調べる",
    cwd: root,
    repo: root,
    base: "main",
    archived: 0,
    state: "ready",
  } as const;
  service.store.add(session);
  const api = await fixtureKubernetes(root, (req, res) => {
    requests.push([req.method, req.url, req.headers.authorization]);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(fixturePod));
  });
  try {
    const view = await dispatchDesktopRequest(
      {
        ...service.api,
        choose: async () => undefined,
        pluginCatalog: async () => "",
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      "kubernetesPodStatus",
      [
        session.id,
        randomUUID(),
        {
          server: api.server,
          ca: api.ca,
          token: "fixture-access",
          namespace: "payments",
          pod: "receipts-7",
        },
      ],
    );
    expect(approvalDetails).toEqual([
      {
        sessionName: session.name,
        worktree: root,
        server: api.server,
        namespace: "payments",
        pod: "receipts-7",
        auth: "bearer",
        trust: "custom",
      },
    ]);
    expect(requests).toEqual([
      ["GET", fixturePodPath, "Bearer fixture-access"],
    ]);
    expect(view).toMatchObject({
      kind: "success",
      value: {
        phase: "Running",
        containers: [
          {
            name: "api",
            kind: "app",
            ready: true,
            restartCount: 2,
            state: "running",
          },
          {
            name: "metrics",
            kind: "app",
            ready: false,
            restartCount: 1,
            state: "waiting",
            reason: "CrashLoopBackOff",
          },
          {
            name: "migrate",
            kind: "init",
            ready: true,
            restartCount: 0,
            state: "terminated",
          },
          { name: "debugger", kind: "ephemeral", state: "unknown" },
        ],
      },
    });
  } finally {
    await api.close();
    await service.shutdown();
    service.store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("コンテナを選び直前ログと現在ログを区別し、Pod の作り直し後はログを表示しない", async () => {
  const root = mkdtempSync(join(tmpdir(), "grove-kubernetes-logs-"));
  const requests: URL[] = [];
  const approvals: unknown[] = [];
  const service = new Service(
    join(root, "profile.sqlite"),
    () => {},
    undefined,
    async (details) => {
      approvals.push(details);
      return true;
    },
  );
  const session = {
    id: "s-receipts",
    name: "ログを調べる",
    cwd: root,
    repo: root,
    base: "main",
    archived: 0,
    state: "ready",
  } as const;
  service.store.add(session);
  let replaceAfterLog = false;
  let uid = fixturePod.metadata.uid;
  const api = await fixtureKubernetes(root, (req, res) => {
    const url = new URL(req.url ?? "", "https://fixture.invalid");
    requests.push(url);
    if (url.pathname.endsWith("/log")) {
      res.setHeader("content-type", "text/plain");
      res.end(
        url.searchParams.get("previous") === "true"
          ? "直前の終了記録\n"
          : "現在の実行記録\n",
      );
      if (replaceAfterLog) uid = "recreated-pod";
    } else {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          ...fixturePod,
          metadata: { ...fixturePod.metadata, uid },
        }),
      );
    }
  });
  try {
    const target = {
      server: api.server,
      ca: api.ca,
      token: "fixture-access",
      namespace: "payments",
      pod: "receipts-7",
    };
    const pod = await service.api.kubernetesPodStatus(
      session.id,
      randomUUID(),
      target,
    );
    if (pod.kind !== "success") throw Error("Pod の状態を取得できません。");
    const read = (kind: "default" | "previous") =>
      dispatchDesktopRequest(
        {
          ...service.api,
          choose: async () => undefined,
          pluginCatalog: async () => "",
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
        },
        "kubernetesPodLogs",
        [
          session.id,
          randomUUID(),
          target,
          {
            uid: pod.value.uid,
            container: "metrics",
            kind,
          },
        ],
      );
    await expect(read("previous")).resolves.toEqual({
      kind: "success",
      value: { text: "直前の終了記録\n", limited: false },
    });
    await expect(read("default")).resolves.toEqual({
      kind: "success",
      value: { text: "現在の実行記録\n", limited: false },
    });
    expect(approvals).toMatchObject([
      { namespace: "payments", pod: "receipts-7" },
      { log: { kind: "previous", container: "metrics", uid: pod.value.uid } },
      { log: { kind: "default", container: "metrics", uid: pod.value.uid } },
    ]);
    expect(requests.map((url) => url.pathname)).toEqual([
      fixturePodPath,
      fixturePodPath,
      fixturePodPath + "/log",
      fixturePodPath,
      fixturePodPath,
      fixturePodPath + "/log",
      fixturePodPath,
    ]);
    expect(Object.fromEntries(requests[2]!.searchParams)).toEqual({
      container: "metrics",
      previous: "true",
      tailLines: "500",
      limitBytes: "1048576",
    });
    replaceAfterLog = true;
    await expect(read("previous")).resolves.toEqual({ kind: "changed" });
    const count = requests.filter((url) =>
      url.pathname.endsWith("/log"),
    ).length;
    await expect(read("previous")).resolves.toEqual({ kind: "changed" });
    expect(
      requests.filter((url) => url.pathname.endsWith("/log")),
    ).toHaveLength(count);
  } finally {
    await api.close();
    await service.shutdown();
    service.store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("確認待ちを中断すると後から承認しても要求を送らない", async () => {
  const root = mkdtempSync(join(tmpdir(), "grove-kubernetes-approval-"));
  let approve!: (allowed: boolean) => void;
  const service = new Service(
    join(root, "profile.sqlite"),
    () => {},
    undefined,
    () =>
      new Promise((resolve) => {
        approve = resolve;
      }),
  );
  const id = "s-waiting";
  const request = randomUUID();
  service.store.add({
    id,
    name: id,
    cwd: root,
    repo: root,
    base: "main",
    archived: 0,
    state: "ready",
  });
  const requests: string[] = [];
  const api = await fixtureKubernetes(root, (req, res) => {
    requests.push(req.url ?? "");
    res.end(JSON.stringify(fixturePod));
  });
  try {
    const reading = service.api.kubernetesPodStatus(id, request, {
      server: api.server,
      ca: api.ca,
      token: "",
      namespace: "payments",
      pod: "receipts-7",
    });
    try {
      dispatchDesktopRequest(
        {
          ...service.api,
          choose: async () => undefined,
          pluginCatalog: async () => "",
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
        },
        "kubernetesCancel",
        [id, request],
      );
    } finally {
      approve(true);
      await expect(reading).resolves.toEqual({ kind: "cancelled" });
    }
    expect(requests).toEqual([]);
  } finally {
    await api.close();
    await service.shutdown();
    service.store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
