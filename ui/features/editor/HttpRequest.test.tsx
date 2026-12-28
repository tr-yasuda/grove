// @vitest-environment jsdom
import { once } from "node:events";
import { createServer } from "node:http";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { requestAtLine } from "../../../src/modules/http/request.ts";
import type { HttpResult } from "../../../src/modules/http/transport.ts";
import { Service } from "../../../src/service.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { useHttpRequest } from "./HttpRequest.tsx";

const session = "注文";
const filename = "requests.HTTP";
const title = "HTTP リクエスト";
const url = "http://127.0.0.1:4040/orders";
const request = `GET ${url}`;
const invoke = vi.fn<Window["grove"]["invoke"]>();
const editing = { current: null as editor.IStandaloneCodeEditor | null };
let host: HTMLDivElement;

function RequestEditor({ path = filename, enabled = true, id = session }) {
  const { toolbar, panel } = useHttpRequest(id, path, enabled, editing);
  return (
    <>
      {toolbar}
      {panel}
    </>
  );
}

beforeEach(() => {
  stubMonacoEnvironment();
  invoke.mockReset().mockImplementation(async (operation, ...args) => {
    if (
      operation === "httpPreview" &&
      typeof args[3] === "string" &&
      typeof args[4] === "number"
    )
      return requestAtLine(args[3], args[4]);
  });
  vi.stubGlobal("grove", { invoke });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  cleanup();
  editing.current?.dispose();
  editing.current = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function attachEditor(value: string, readOnly = false) {
  const pane = editor.create(host, {
    value,
    readOnly,
    minimap: { enabled: false },
    overviewRulerLanes: 0,
    dimension: { width: 640, height: 240 },
  });
  editing.current = pane;
  return pane;
}

function requestButton() {
  return screen.getByRole("button", { name: title });
}

function requestPanel() {
  return within(screen.getByRole("region", { name: title }));
}

function callsFor(operation: string) {
  return invoke.mock.calls.filter(([name]) => name === operation);
}

test("保存前の本文からカーソル位置の1件を表示し、確認後にだけ同じリクエストを送信する", async () => {
  const pane = attachEditor("GET http://localhost/health\n### 注文\n");
  render(<RequestEditor />);
  const body = '<order id="二"/>\r\n<note/>';
  const contents = `GET http://localhost/health\r\n### 注文\r\nPOST ${url}\r\nContent-Type: application/xml\r\n\r\n${body}`;
  act(() => {
    pane.getModel()?.setEOL(editor.EndOfLineSequence.CRLF);
    pane.setValue(contents);
    pane.setPosition({ lineNumber: 7, column: 1 });
  });
  const response = deferred<HttpResult>();
  const parseRequest = invoke.getMockImplementation();
  invoke.mockImplementation((operation, ...args) =>
    operation === "httpSend"
      ? response.promise
      : (parseRequest?.(operation, ...args) ?? Promise.resolve(undefined)),
  );
  const user = userEvent.setup();

  await user.click(requestButton());
  const panel = requestPanel();
  expect(await panel.findByText(`POST ${url}`)).toBeDefined();
  expect(panel.getByRole("heading").textContent).toContain("3 行目");
  expect(panel.getByText("Content-Type: application/xml")).toBeDefined();
  expect(panel.getByText("<order", { exact: false }).textContent).toBe(body);
  expect(panel.queryByText("GET http://localhost/health")).toBeNull();
  expect(callsFor("httpSend")).toEqual([]);
  expect(callsFor("httpPreview")).toEqual([
    ["httpPreview", session, filename, expect.any(String), contents, 7],
  ]);
  const id = callsFor("httpPreview")[0][3];
  await user.dblClick(panel.getByRole("button", { name: "1件を送信" }));
  expect(panel.getByRole("status").textContent).toBe("送信中…");
  expect(panel.queryByRole("button", { name: "1件を送信" })).toBeNull();
  await act(() =>
    response.resolve({
      kind: "response",
      status: 201,
      body: "注文を登録しました。",
      headers: [["Location", "/orders/2"]],
      truncated: true,
    }),
  );
  expect(panel.getByRole("status").textContent).toBe("HTTP 201");
  expect(panel.getByText("注文を登録しました。")).toBeDefined();
  expect(panel.getByText("本文は先頭256 KiBまでです。")).toBeDefined();
  await user.click(panel.getByText("応答ヘッダー"));
  expect(panel.getByText("Location: /orders/2")).toBeDefined();
  await user.click(panel.getByText("リクエストのヘッダーと本文"));
  expect(panel.getByText("Content-Type: application/xml")).toBeDefined();
  expect(callsFor("httpSend")).toEqual([["httpSend", session, filename, id]]);
  expect(pane.getModel()?.getValue(undefined, true)).toBe(contents);
});

test.each([
  ["ファイル容量", "a".repeat(512 * 1024 + 1), /512 KiB/],
  ["メソッドとURL", "# メモ", /メソッドと URL/],
  ["宛先", "GET https://example.invalid/orders", /いずれかを指定/],
  ["禁止ヘッダー", `${request}\nHost: localhost`, /ヘッダーの名前と値/],
  ["ヘッダー容量", `${request}\nX-Large: ${"a".repeat(16 * 1024)}`, /16 KiB/],
  ["本文容量", `POST ${url}\n\n${"a".repeat(256 * 1024 + 1)}`, /256 KiB/],
  ["未対応の本文", `HEAD ${url}\n\nhello`, /HEAD の本文/],
])("%sの不備を説明し、送信を提供しない", async (_, source, message) => {
  attachEditor(source);
  render(<RequestEditor />);
  await userEvent.setup().click(requestButton());
  const panel = requestPanel();
  expect((await panel.findByRole("alert")).textContent).toMatch(message);
  expect(panel.queryByRole("button", { name: "1件を送信" })).toBeNull();
  expect(callsFor("httpSend")).toEqual([]);
});

test.each([
  ["timedOut", /10秒.*サーバーで処理されたか/],
  ["expired", /もう一度プレビュー/],
  ["mockChanged", /送信しませんでした。もう一度プレビュー/],
  ["busy", /別のリクエストを送信中/],
  ["failed", /再送する前に、サーバーで処理されたか/],
  ["rejected", /再送する前に、サーバーで処理されたか/],
])(
  "送信の結果が%sのとき次に確認することを表示し、同じ確認から再送を提供しない",
  async (kind, message) => {
    attachEditor(request);
    const parseRequest = invoke.getMockImplementation();
    invoke.mockImplementation(async (operation, ...args) => {
      if (operation !== "httpSend") return parseRequest?.(operation, ...args);
      if (kind === "rejected") throw Error("IPC disconnected");
      return { kind };
    });
    render(<RequestEditor />);
    const user = userEvent.setup();
    await user.click(requestButton());
    const panel = requestPanel();
    await user.click(await panel.findByRole("button", { name: "1件を送信" }));
    expect((await panel.findByRole("alert")).textContent).toMatch(message);
    expect(panel.queryByRole("button", { name: "1件を送信" })).toBeNull();
    expect(callsFor("httpSend")).toHaveLength(1);
  },
);

test.each([
  ["空の本文", { status: 204, body: "" }, false],
  ["テキストでない本文", { status: 200, body: null }, true],
])(
  "%sの応答はHTTPステータスと表示できる情報だけを出す",
  async (_, result, unavailable) => {
    attachEditor(request);
    const parseRequest = invoke.getMockImplementation();
    invoke.mockImplementation(async (operation, ...args) =>
      operation === "httpSend"
        ? { kind: "response", ...result, headers: [], truncated: false }
        : parseRequest?.(operation, ...args),
    );
    render(<RequestEditor />);
    const user = userEvent.setup();
    await user.click(requestButton());
    const panel = requestPanel();
    await user.click(await panel.findByRole("button", { name: "1件を送信" }));
    expect(panel.getByRole("status").textContent).toBe(`HTTP ${result.status}`);
    expect(!!panel.queryByText("本文は表示できない形式です。")).toBe(
      unavailable,
    );
    expect(panel.queryByText("本文は先頭256 KiBまでです。")).toBeNull();
    expect(panel.queryByText("応答ヘッダー")).toBeNull();
    expect(panel.queryByText("リクエストのヘッダーと本文")).toBeNull();
  },
);

test("送信を中断し、サーバーで処理済みか確認するまで再送を提供しない", async () => {
  attachEditor(request);
  const response = deferred<HttpResult>();
  const parseRequest = invoke.getMockImplementation();
  invoke.mockImplementation(async (operation, ...args) => {
    if (operation === "httpSend") return response.promise;
    if (operation === "httpCancel") {
      response.resolve({ kind: "cancelled" });
      throw Error("IPC disconnected");
    }
    return parseRequest?.(operation, ...args);
  });
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const panel = requestPanel();
  await user.click(await panel.findByRole("button", { name: "1件を送信" }));
  await user.click(panel.getByRole("button", { name: "送信を中断" }));
  const id = callsFor("httpPreview")[0][3];
  expect(callsFor("httpCancel")).toEqual([
    ["httpCancel", session, filename, id],
  ]);
  expect((await panel.findByRole("alert")).textContent).toMatch(
    /中断しました。サーバーで処理されたか/,
  );
  expect(screen.getByRole("region", { name: title })).toBe(
    document.activeElement,
  );
  expect(panel.queryByRole("button", { name: "1件を送信" })).toBeNull();
});

test.each(["本文を編集", "セッションを切り替え"])(
  "プレビュー中に%sすると前の確認を破棄し、遅れて届いた結果を送信できない",
  async (change) => {
    const pane = attachEditor(request);
    const pending = deferred<unknown>();
    invoke.mockReturnValueOnce(pending.promise);
    const view = render(<RequestEditor />);
    const user = userEvent.setup();
    await user.click(requestButton());
    expect(requestPanel().getByRole("status").textContent).toBe("確認中…");
    const id = callsFor("httpPreview")[0][3];
    if (change === "本文を編集")
      act(() => pane.setValue("GET http://localhost/new"));
    else view.rerender(<RequestEditor id="カタログ" />);

    expect(callsFor("httpCancel")).toEqual([
      ["httpCancel", session, filename, id],
    ]);
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    await user.click(requestButton());
    const newRequest =
      change === "本文を編集" ? "GET http://localhost/new" : request;
    expect(await requestPanel().findByText(newRequest)).toBeDefined();
    const newPreview = callsFor("httpPreview")[1];
    expect(newPreview[1]).toBe(change === "本文を編集" ? session : "カタログ");
    expect(newPreview[3]).not.toBe(id);
    await act(() =>
      pending.resolve(requestAtLine("GET http://localhost/stale", 1)),
    );
    expect(requestPanel().queryByText("GET http://localhost/stale")).toBeNull();
    expect(requestPanel().getByText(newRequest)).toBeDefined();
    expect(callsFor("httpSend")).toEqual([]);
  },
);

test("閉じた送信の遅い応答を無視し、IME確定でプレビューを閉じない", async () => {
  attachEditor(request);
  const response = deferred<HttpResult>();
  const parseRequest = invoke.getMockImplementation();
  invoke.mockImplementation((operation, ...args) =>
    operation === "httpSend"
      ? response.promise
      : (parseRequest?.(operation, ...args) ?? Promise.resolve(undefined)),
  );
  render(<RequestEditor />);
  const user = userEvent.setup();
  const opener = requestButton();
  await user.click(opener);
  const section = screen.getByRole("region", { name: title });
  fireEvent.keyDown(section, { key: "a" });
  fireEvent.keyDown(section, { key: "Escape", isComposing: true });
  expect(section.isConnected).toBe(true);
  await user.click(
    await within(section).findByRole("button", { name: "1件を送信" }),
  );
  await user.keyboard("{Escape}");
  const id = callsFor("httpPreview")[0][3];
  expect(callsFor("httpCancel")).toEqual([
    ["httpCancel", session, filename, id],
  ]);
  expect(opener).toBe(document.activeElement);
  await act(() => response.resolve({ kind: "cancelled" }));
  expect(screen.queryByRole("region", { name: title })).toBeNull();

  await user.click(opener);
  await user.click(
    within(screen.getByRole("region", { name: title })).getByRole("button", {
      name: "閉じる",
    }),
  );
  expect(opener).toBe(document.activeElement);
});

test("プレビューの通信エラーを表示し、閉じた後のエラーには画面を戻さない", async () => {
  attachEditor(request);
  const pending = deferred<void>();
  invoke.mockRejectedValueOnce(Error("IPC disconnected"));
  render(<RequestEditor />);
  const user = userEvent.setup();
  const opener = requestButton();
  await user.click(opener);
  expect((await requestPanel().findByRole("alert")).textContent).toBe(
    "リクエストを確認できませんでした。",
  );
  await user.click(opener);
  expect(screen.queryByRole("region", { name: title })).toBeNull();

  invoke.mockReturnValueOnce(
    pending.promise.then(() => {
      throw Error("IPC disconnected");
    }),
  );
  await user.click(opener);
  expect(requestPanel().getByRole("status").textContent).toBe("確認中…");
  await user.click(opener);
  await act(() => pending.resolve());
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(callsFor("httpSend")).toEqual([]);
});

test("本文を開けないときはプレビューせず、比較画面と拡張子の異なるファイルには操作を出さない", async () => {
  const view = render(<RequestEditor path="notes.txt" />);
  expect(screen.queryByRole("button", { name: title })).toBeNull();
  view.rerender(<RequestEditor enabled={false} />);
  expect(screen.queryByRole("button", { name: title })).toBeNull();
  view.rerender(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const pane = attachEditor(request, true);
  await user.click(requestButton());
  const model = pane.getModel();
  act(() => pane.setModel(null));
  await user.click(requestButton());
  model?.dispose();
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

function connectRequestService(service: Service) {
  service.store.add({
    id: session,
    name: session,
    repo: "/repo",
    cwd: "/tree/orders",
    base: "base",
    archived: 0,
    state: "ready",
  });
  invoke.mockImplementation(async (operation, ...args) => {
    const handler: unknown = Reflect.get(service.api, operation);
    if (typeof handler !== "function")
      throw Error("試験対象の操作が見つかりません。");
    return Reflect.apply(handler, service.api, args);
  });
}

test.each([
  {
    header: "Host",
    requestSource: (origin: string) =>
      `GET http://localhost:${new URL(origin).port}/orders`,
    message:
      "ファイルのホスト名ではモックが HTTP 403 を返します。送信先でローカル API モックを選んでください。",
  },
  {
    header: "Sec-Fetch-Site",
    requestSource: (origin: string) =>
      `GET ${origin}/orders\nSec-Fetch-Site: cross-site`,
    message:
      "この Sec-Fetch-Site ではモックが HTTP 403 を返します。Sec-Fetch-Site を削除してください。",
  },
])(
  "$header が拒否されるとき、送信前に原因に合った HTTP 403 の案内を表示する",
  async ({ requestSource, message }) => {
    const service = new Service(":memory:", () => {});
    try {
      connectRequestService(service);
      const mock = await service.api.httpMockStart(session, {
        method: "GET",
        path: "/orders",
        status: 503,
        body: '{"error":"maintenance"}',
      });
      attachEditor(requestSource(mock.origin));
      render(<RequestEditor />);
      const user = userEvent.setup();
      await user.click(requestButton());
      const panel = requestPanel();

      expect(await panel.findByText(message, { exact: true })).toBeDefined();
      expect(callsFor("httpSend")).toHaveLength(0);
      await user.click(panel.getByRole("button", { name: "1件を送信" }));
      expect(await panel.findByText("HTTP 403", { exact: true })).toBeDefined();
    } finally {
      cleanup();
      await service.shutdown();
      service.store.db.close();
    }
  },
);

test("ローカル API モックの URL を使い、同じ .http の操作で更新前後の JSON 応答を受け取る", async () => {
  const mockTitle = "ローカル API モック";
  const pane = attachEditor(request);
  const receiveFileRequest = vi.fn();
  await using original = createServer((_, response) => {
    receiveFileRequest();
    response.end("ファイルに記述した送信先");
  });
  original.listen(0, "127.0.0.1");
  await once(original, "listening");
  const address = original.address();
  if (!address || typeof address === "string")
    throw Error("試験の送信先を取得できません。");
  const originalUrl = `http://127.0.0.1:${address.port}/orders?page=2`;
  const service = new Service(":memory:", () => {});
  try {
    connectRequestService(service);

    render(<RequestEditor />);
    const user = userEvent.setup();
    const mockButton = screen.getByRole("button", { name: mockTitle });

    await user.click(requestButton());
    expect(await requestPanel().findByText(request)).toBeDefined();
    await user.click(mockButton);
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    expect(callsFor("httpCancel")).toHaveLength(1);
    const area = within(screen.getByRole("region", { name: mockTitle }));
    expect(await area.findByText("停止中")).toBeDefined();
    const path = area.getByRole<HTMLInputElement>("textbox", { name: "パス" });
    const body = area.getByRole("textbox", { name: "JSON 本文" });
    const initialBody = '{"orders":["ペン"]}';
    await user.selectOptions(
      area.getByRole("combobox", { name: "メソッド" }),
      "POST",
    );
    await user.clear(path);
    await user.type(path, "/orders");
    await user.clear(body);
    await user.paste(initialBody);
    await user.click(area.getByRole("button", { name: "起動する" }));
    expect(await area.findByText("実行中 · HTTP 200")).toBeDefined();
    expect(path.readOnly).toBe(true);
    expect(area.queryByRole("combobox", { name: "メソッド" })).toBeNull();
    expect(area.getByText("POST")).toBeDefined();
    const address = area.getByRole<HTMLInputElement>("textbox", {
      name: "モック URL",
    });
    expect(address.value).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/orders$/);
    expect(callsFor("httpMockStart")).toEqual([
      [
        "httpMockStart",
        session,
        { method: "POST", path: "/orders", status: 200, body: initialBody },
      ],
    ]);

    await user.click(area.getByRole("button", { name: "URL をコピー" }));
    expect(await area.findByText("URL をコピーしました")).toBeDefined();
    const copiedUrl = await navigator.clipboard.readText();
    expect(copiedUrl).toBe(address.value);
    expect(pane.getValue()).toBe(request);
    act(() =>
      pane.setValue(
        `POST ${originalUrl}\nOrigin: ${new URL(originalUrl).origin}`,
      ),
    );
    await user.click(requestButton());
    await user.click(
      await requestPanel().findByRole("radio", {
        name: "このセッションのローカル API モック",
      }),
    );
    expect(
      await requestPanel().findByText(/この Origin ではモックが HTTP 403/),
    ).toBeDefined();
    expect(callsFor("httpSend")).toHaveLength(0);
    act(() => pane.setValue(`POST ${originalUrl}`));
    await user.click(requestButton());
    expect(screen.queryByRole("region", { name: mockTitle })).toBeNull();
    const requestToMock = requestPanel();
    const mockDestination = await requestToMock.findByRole("radio", {
      name: "このセッションのローカル API モック",
    });
    const fileDestination = requestToMock.getByRole("radio", {
      name: "ファイルの URL",
    });
    expect(requestToMock.getByText(`POST ${originalUrl}`)).toBeDefined();
    await user.click(mockDestination);
    expect(requestToMock.getByText(`POST ${copiedUrl}?page=2`)).toBeDefined();
    await user.click(fileDestination);
    expect(requestToMock.getByText(`POST ${originalUrl}`)).toBeDefined();
    expect(callsFor("httpSend")).toHaveLength(0);
    await user.click(mockDestination);
    await user.click(requestToMock.getByRole("button", { name: "1件を送信" }));
    expect(callsFor("httpSend")).toEqual([
      ["httpSend", session, filename, expect.any(String), "mock"],
    ]);
    expect(await requestPanel().findByText("HTTP 200")).toBeDefined();
    expect(requestPanel().getByText(initialBody)).toBeDefined();

    await user.click(mockButton);
    expect(await area.findByText("実行中 · HTTP 200")).toBeDefined();
    const status = area.getByRole("spinbutton", { name: "ステータス" });
    await user.clear(status);
    await user.type(status, "503");
    await user.clear(body);
    const failureBody = '{"error":"maintenance"}';
    await user.paste(failureBody);
    await user.click(area.getByRole("button", { name: "応答を更新" }));
    expect(await area.findByText("実行中 · HTTP 503")).toBeDefined();
    expect(address.value).toBe(copiedUrl);
    expect(area.queryByText("URL をコピーしました")).toBeNull();
    await user.click(requestButton());
    await user.click(
      await requestPanel().findByRole("radio", {
        name: "このセッションのローカル API モック",
      }),
    );
    await user.click(requestPanel().getByRole("button", { name: "1件を送信" }));
    expect(await requestPanel().findByText("HTTP 503")).toBeDefined();
    expect(requestPanel().getByText(failureBody)).toBeDefined();
    expect(receiveFileRequest).not.toHaveBeenCalled();

    await user.click(mockButton);
    await user.click(await area.findByRole("button", { name: "停止する" }));
    expect(await area.findByText("停止中")).toBeDefined();
    expect(area.queryByRole("textbox", { name: "モック URL" })).toBeNull();
    expect(await service.api.httpMockStatus(session)).toEqual({
      kind: "stopped",
    });
    await user.click(mockButton);
    expect(screen.queryByRole("region", { name: mockTitle })).toBeNull();
    expect(mockButton).toBe(document.activeElement);
    await user.click(mockButton);
    expect(await area.findByText("停止中")).toBeDefined();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: mockTitle })).toBeNull();
    expect(mockButton).toBe(document.activeElement);
  } finally {
    cleanup();
    await service.shutdown();
    service.store.db.close();
  }
});
