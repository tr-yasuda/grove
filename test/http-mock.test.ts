import { errorWithMessage } from "./errorWithMessage.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createConnection } from "node:net";
import { get, Server, type IncomingHttpHeaders } from "node:http";
import { expect, test, vi } from "vitest";
import {
  validateMockRoute,
  type HttpMockRoute,
} from "../src/modules/http/mockDefinition.ts";
import { Service } from "../src/service.ts";

function httpMockService() {
  const service = new Service(":memory:", () => {});
  for (const id of ["orders", "catalog"]) {
    service.store.add({
      id,
      name: id,
      repo: "/repo",
      cwd: `/tree/${id}`,
      base: "base",
      archived: 0,
      state: "ready",
    });
  }
  return {
    service,
    async [Symbol.asyncDispose]() {
      await service.shutdown();
      service.store.db.close();
    },
  };
}

test("起動したモックの固定 JSON を既存の HTTP クライアントで受け取る", async () => {
  await using fixture = httpMockService();
  const { api } = fixture.service;
  const mock = await api.httpMockStart("orders", {
    method: "GET",
    path: "/orders",
    status: 200,
    body: '{"orders":["ペン"]}',
  });
  expect(mock.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const confirmation = crypto.randomUUID();
  expect(
    api.httpPreview(
      "orders",
      "api.http",
      confirmation,
      `GET ${mock.origin}/orders`,
      1,
    ).kind,
  ).toBe("preview");
  expect(await api.httpSend("orders", "api.http", confirmation)).toMatchObject({
    kind: "response",
    status: 200,
    body: '{"orders":["ペン"]}',
  });
});

test("同じ URL で応答を更新し、別セッションの更新を拒否する", async () => {
  await using fixture = httpMockService();
  const { api } = fixture.service;
  const mock = await api.httpMockStart("orders", {
    method: "POST",
    path: "/orders",
    status: 200,
    body: '{"accepted":true}',
  });
  const url = `${mock.origin}/orders`;
  await expect(
    api.httpMockUpdate("catalog", mock.id, { status: 503, body: "null" }),
  ).rejects.toThrow(errorWithMessage("実行中のモックが見つかりません。"));
  expect((await fetch(url, { method: "POST" })).status).toBe(200);
  await api.httpMockUpdate("orders", mock.id, {
    status: 503,
    body: '{"error":"maintenance"}',
  });
  const response = await fetch(url, { method: "POST", body: "sample request" });
  expect(response.status).toBe(503);
  expect(await response.text()).toBe('{"error":"maintenance"}');
});

test("指定したモックの接続だけを停止し、再起動前の操作を拒否する", async () => {
  await using fixture = httpMockService();
  const { api } = fixture.service;
  const route: HttpMockRoute = {
    method: "GET",
    path: "/items",
    status: 200,
    body: "[]",
  };
  expect(await api.httpMockStatus("orders")).toEqual({ kind: "stopped" });
  const orders = await api.httpMockStart("orders", route);
  const catalog = await api.httpMockStart("catalog", route);
  await expect(api.httpMockStop("catalog", orders.id)).rejects.toThrow(
    errorWithMessage("実行中のモックが見つかりません。"),
  );

  await api.httpMockStop("orders", orders.id);
  expect(await api.httpMockStatus("orders")).toEqual({ kind: "stopped" });
  await expect(fetch(`${orders.origin}/items`)).rejects.toThrow(
    errorWithMessage("fetch failed"),
  );
  expect((await fetch(`${catalog.origin}/items`)).status).toBe(200);

  const restarted = await api.httpMockStart("orders", route);
  expect(restarted.id).not.toBe(orders.id);
  await expect(api.httpMockStop("orders", orders.id)).rejects.toThrow(
    errorWithMessage("実行中のモックが見つかりません。"),
  );
  await expect(
    api.httpMockUpdate("orders", orders.id, { status: 503, body: "null" }),
  ).rejects.toThrow(errorWithMessage("実行中のモックが見つかりません。"));
  expect((await fetch(`${restarted.origin}/items`)).status).toBe(200);
});

test("不正な経路と応答を拒否し、実行中の固定 JSON を保つ", async () => {
  await using fixture = httpMockService();
  const { api } = fixture.service;
  const route: HttpMockRoute = {
    method: "GET",
    path: "/items",
    status: 200,
    body: "[]",
  };
  for (const method of ["CONNECT", "HEAD"])
    expect(() => validateMockRoute({ ...route, method })).toThrow(
      errorWithMessage(
        "メソッド、URL のパス、ステータス、JSON 本文を確認してください。",
      ),
    );
  const invalidRoutes: [Partial<HttpMockRoute>, string][] = [
    [{ path: "http://127.0.0.1/items" }, "/ から始まる URL のパス"],
    [{ path: "//other/items" }, "/ から始まる URL のパス"],
    [{ path: "/a/../items" }, "/ から始まる URL のパス"],
    [{ path: "/items?offset=1" }, "/ から始まる URL のパス"],
    [{ status: 101 }, "ステータス、JSON 本文を確認"],
    [{ status: 204 }, "JSON 本文を返せるステータス"],
    [{ status: 205 }, "JSON 本文を返せるステータス"],
    [{ status: 304 }, "JSON 本文を返せるステータス"],
    [{ status: 600 }, "ステータス、JSON 本文を確認"],
    [{ body: "{invalid}" }, "有効な JSON"],
    [{ body: '"\u0085"' }, "制御文字はエスケープ"],
    [{ body: `"${"あ".repeat(90_000)}"` }, "256 KiB 以内"],
  ];
  for (const [patch, message] of invalidRoutes) {
    await expect(
      api.httpMockStart("orders", { ...route, ...patch }),
    ).rejects.toThrow(errorWithMessage(message));
  }
  const mock = await api.httpMockStart("orders", route);
  await expect(
    api.httpMockUpdate("orders", mock.id, { status: 503, body: "{invalid}" }),
  ).rejects.toThrow(errorWithMessage("有効な JSON"));
  const response = await fetch(`${mock.origin}/items`);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("[]");
});

test("未定義のメソッド・パスと別オリジンからの接続に固定応答を返さない", async () => {
  await using fixture = httpMockService();
  const { api } = fixture.service;
  const mock = await api.httpMockStart("orders", {
    method: "GET",
    path: "/orders",
    status: 200,
    body: '{"mock":true}',
  });
  const url = `${mock.origin}/orders`;
  expect(await (await fetch(`${url}?limit=2`)).json()).toEqual({ mock: true });
  for (const response of [
    await fetch(url, { method: "POST", body: "クライアントからの本文" }),
    await fetch(`${url}/unknown`),
  ]) {
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "No matching route" });
  }
  for (const headers of [
    { Host: "localhost:" + new URL(url).port },
    { Origin: "http://localhost:3000" },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    const response = await new Promise<{
      status: number | undefined;
      headers: IncomingHttpHeaders;
      body: string;
    }>((resolve, reject) => {
      get(url, { headers }, async (result) => {
        try {
          result.setEncoding("utf8");
          let body = "";
          for await (const chunk of result) body += chunk;
          resolve({ status: result.statusCode, headers: result.headers, body });
        } catch (error) {
          reject(error);
        }
      }).on("error", reject);
    });
    expect(response.status).toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(response.body).not.toContain('"mock"');
  }
});

test("画面の再読み込みで起動途中のリスナーを残さず、再起動できる", async () => {
  await using fixture = httpMockService();
  const { service } = fixture;
  const { api } = service;
  const route: HttpMockRoute = {
    method: "GET",
    path: "/items",
    status: 200,
    body: "[]",
  };
  const cancelled = assert.rejects(
    api.httpMockStart("orders", route),
    /モックの起動を取り消しました。/,
  );
  await Promise.all([cancelled, service.resetHttpMocks()]);
  expect(await api.httpMockStatus("orders")).toEqual({ kind: "stopped" });
  const restarted = await api.httpMockStart("orders", route);
  expect((await fetch(`${restarted.origin}/items`)).status).toBe(200);
});

test("アーカイブ時に保留中の接続を閉じ、別セッションの応答を保つ", async () => {
  await using fixture = httpMockService();
  const { api } = fixture.service;
  const route: HttpMockRoute = {
    method: "GET",
    path: "/items",
    status: 200,
    body: "[]",
  };
  const orders = await api.httpMockStart("orders", route);
  const catalog = await api.httpMockStart("catalog", route);
  const address = new URL(orders.origin);
  const socket = createConnection({
    host: address.hostname,
    port: Number(address.port),
  });
  try {
    const signal = AbortSignal.timeout(2_000);
    await once(socket, "connect", { signal });
    const closed = once(socket, "close", { signal });
    api.archive("orders", true);
    await closed;
    expect(await api.httpMockStatus("orders")).toEqual({ kind: "archived" });
    await expect(fetch(`${orders.origin}/items`)).rejects.toThrow(
      errorWithMessage("fetch failed"),
    );
    await expect(api.httpMockStart("orders", route)).rejects.toThrow(
      errorWithMessage("アーカイブ済みのセッションでは起動できません。"),
    );
    expect((await fetch(`${catalog.origin}/items`)).status).toBe(200);
  } finally {
    socket.destroy();
  }
});

test("起動後に接続受付が失敗したモックだけを閉じる", async () => {
  await using fixture = httpMockService();
  const { api } = fixture.service;
  const route: HttpMockRoute = {
    method: "GET",
    path: "/items",
    status: 200,
    body: "[]",
  };
  const listen = vi.spyOn(Server.prototype, "listen");
  try {
    const orders = await api.httpMockStart("orders", route);
    const catalog = await api.httpMockStart("catalog", route);
    const server = listen.mock.contexts[0];
    assert(server instanceof Server);
    expect(server.address()).toMatchObject({
      address: "127.0.0.1",
      family: "IPv4",
    });
    server.emit("error", Error("接続受付に失敗しました"));
    await once(server, "close", { signal: AbortSignal.timeout(2_000) });
    expect(await api.httpMockStatus("orders")).toEqual({ kind: "stopped" });
    await expect(fetch(`${orders.origin}/items`)).rejects.toThrow(
      errorWithMessage("fetch failed"),
    );
    expect((await fetch(`${catalog.origin}/items`)).status).toBe(200);
  } finally {
    listen.mockRestore();
  }
});

test("接続数に達したモックへの新規接続を閉じ、別セッションは応答する", async () => {
  await using fixture = httpMockService();
  const { api } = fixture.service;
  const route: HttpMockRoute = {
    method: "GET",
    path: "/items",
    status: 200,
    body: "[]",
  };
  const orders = await api.httpMockStart("orders", route);
  const catalog = await api.httpMockStart("catalog", route);
  const address = new URL(orders.origin);
  const options = { host: address.hostname, port: Number(address.port) };
  const signal = AbortSignal.timeout(2_000);
  const existing = Array.from({ length: 32 }, () => createConnection(options));
  try {
    await Promise.all(
      existing.map((socket) => once(socket, "connect", { signal })),
    );
    const extra = createConnection(options);
    try {
      await once(extra, "close", { signal });
    } finally {
      extra.destroy();
    }
    expect((await fetch(`${catalog.origin}/items`)).status).toBe(200);
  } finally {
    for (const socket of existing) socket.destroy();
  }
});
