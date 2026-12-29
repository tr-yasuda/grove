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
import { listenLoopback } from "../../../test/fixtures/loopbackServer.ts";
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

const modulithEndpoint = "http://localhost:8080/actuator/modulith";
const modulithBody = JSON.stringify({
  sales: {
    displayName: "注文",
    basePackage: "example.orders",
    dependencies: [{ target: "catalog", types: ["USES_COMPONENT"] }],
  },
  catalog: {
    displayName: "商品",
    basePackage: "example.catalog",
    dependencies: [],
  },
});
type Response = Extract<HttpResult, { kind: "response" }>;

function respondToHttpSend(response: Partial<Omit<Response, "kind">> = {}) {
  const preview = invoke.getMockImplementation();
  invoke.mockImplementation(async (operation, ...args) =>
    operation === "httpSend"
      ? {
          kind: "response",
          status: 200,
          headers: [
            ["Content-Type", "application/vnd.spring-boot.actuator.v3+json"],
          ],
          truncated: false,
          body: modulithBody,
          ...response,
        }
      : preview?.(operation, ...args),
  );
}

test("確認して送った Modulith の応答から実際の依存元と依存先を示す", async () => {
  attachEditor(`GET ${modulithEndpoint}`);
  respondToHttpSend();
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const panel = requestPanel();
  expect(await panel.findByText(`GET ${modulithEndpoint}`)).toBeDefined();
  expect(callsFor("httpSend")).toHaveLength(0);
  await user.click(panel.getByRole("button", { name: "1件を送信" }));
  const table = await panel.findByRole("table", {
    name: "応答の Spring Modulith 依存関係",
  });
  const [headers, dependency] = within(table).getAllByRole("row");
  expect(
    within(headers)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["依存元", "依存先", "依存種別"]);
  expect(
    within(dependency)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["sales注文", "catalog商品", "USES_COMPONENT"]);
  const body = panel.getByText(modulithBody, { exact: true });
  expect(body.closest("details")?.open).toBe(false);
  await user.click(panel.getByText("応答本文", { exact: true }));
  expect(body.closest("details")?.open).toBe(true);
  expect(callsFor("httpSend")).toHaveLength(1);
});

test("別名の管理パスでも完全な Actuator JSON の依存元と依存先を表示する", async () => {
  attachEditor("GET http://localhost:8080/manage/architecture?profile=local");
  respondToHttpSend();
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const panel = requestPanel();
  await user.click(await panel.findByRole("button", { name: "1件を送信" }));
  expect(await panel.findByText("HTTP 200", { exact: true })).toBeDefined();
  expect(panel.queryByRole("table")).toBeNull();
  const body = panel.getByText(modulithBody, { exact: true });
  expect(body.closest("details")).toBeNull();
  await user.click(panel.getByText("この応答を Spring Modulith として表示"));
  const table = await panel.findByRole("table", {
    name: "応答の Spring Modulith 依存関係",
  });
  expect(
    within(table)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["sales注文", "catalog商品", "USES_COMPONENT"]);
  expect(body.closest("details")).toBeNull();
});

test("種別が表示上限を超えた Actuator 応答は依存表にせず本文を開いたままにする", async () => {
  attachEditor(`GET ${modulithEndpoint}`);
  const parsed: Record<string, { dependencies: { types: string[] }[] }> =
    JSON.parse(modulithBody);
  parsed.sales.dependencies[0].types = Array.from(
    { length: 33 },
    (_, index) => `KIND_${index}`,
  );
  const body = JSON.stringify(parsed);
  respondToHttpSend({ body });
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const panel = requestPanel();
  await user.click(await panel.findByRole("button", { name: "1件を送信" }));
  expect((await panel.findByRole("alert")).textContent).toContain("表示上限");
  expect(panel.getByText(body, { exact: true }).closest("details")).toBeNull();
  expect(panel.queryByRole("table")).toBeNull();
});

test.each([
  [{ status: 404 }, /公開設定/],
  [{ status: 401 }, /アクセス権/],
  [{ status: 403 }, /アクセス権/],
  [{ status: 206 }, /HTTP ステータス/],
  [{ truncated: true }, /完全な応答本文/],
  [{ body: null }, /JSON の形式/],
  [{ body: '{"catalog":{"basePackage":false}}' }, /JSON の形式/],
] satisfies [Partial<Response>, RegExp][])(
  "失敗、途中までの本文、または不正な Actuator 応答では依存表を表示しない (%j)",
  async (response: Partial<Response>, problem) => {
    attachEditor(`GET ${modulithEndpoint}?profile=local`);
    respondToHttpSend(response);
    render(<RequestEditor />);
    const user = userEvent.setup();
    await user.click(requestButton());
    const panel = requestPanel();
    await user.click(await panel.findByRole("button", { name: "1件を送信" }));
    expect((await panel.findByRole("alert")).textContent).toMatch(problem);
    expect(panel.getByText(`HTTP ${response.status ?? 200}`)).toBeDefined();
    expect(panel.queryByRole("table")).toBeNull();
    expect(callsFor("httpSend")).toHaveLength(1);
  },
);

test("依存元と依存先の方向と種別を組み合わせ、同じ表示名でも ID で絞り込む", async () => {
  attachEditor(`GET ${modulithEndpoint}`);
  const shop = { displayName: "Shop", basePackage: "fixture.shop" };
  respondToHttpSend({
    body: JSON.stringify({
      sales: {
        ...shop,
        dependencies: [{ target: "catalog", types: ["USES_COMPONENT"] }],
      },
      catalog: {
        ...shop,
        dependencies: [{ target: "sales", types: ["ENTITY"] }],
      },
      report: {
        ...shop,
        dependencies: [
          { target: "sales", types: ["ENTITY", "EVENT_LISTENER"] },
        ],
      },
      manual: {
        displayName: "Manual",
        basePackage: "fixture.manual",
        dependencies: [],
      },
    }),
  });
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const panel = requestPanel();
  await user.click(await panel.findByRole("button", { name: "1件を送信" }));
  const module = await panel.findByRole("combobox", { name: "モジュール" });
  const direction = panel.getByRole<HTMLSelectElement>("combobox", {
    name: "方向",
  });
  const type = panel.getByRole("combobox", { name: "依存種別" });
  expect(direction.disabled).toBe(true);
  await user.selectOptions(module, "sales");
  expect(direction.disabled).toBe(false);
  await user.selectOptions(direction, "incoming");
  expect(panel.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "catalogShop",
    "salesShop",
    "ENTITY",
    "reportShop",
    "salesShop",
    "ENTITYEVENT_LISTENER",
  ]);
  await user.selectOptions(type, "EVENT_LISTENER");
  expect(panel.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "reportShop",
    "salesShop",
    "ENTITYEVENT_LISTENER",
  ]);
  await user.selectOptions(direction, "outgoing");
  expect(panel.queryByRole("table")).toBeNull();
  expect(panel.getByText("条件に一致する依存関係がありません。")).toBeDefined();
  await user.selectOptions(type, "");
  expect(panel.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "salesShop",
    "catalogShop",
    "USES_COMPONENT",
  ]);
  await user.selectOptions(module, "manual");
  expect(panel.getByText("fixture.manual", { exact: true })).toBeDefined();
  await user.selectOptions(module, "");
  expect(direction.value).toBe("both");
  expect(direction.disabled).toBe(true);
  expect(panel.getAllByRole("row")).toHaveLength(4);
  expect(callsFor("httpSend")).toHaveLength(1);
});

test("種別の前後や途中に空白があっても、応答の種別を選んで絞り込める", async () => {
  attachEditor(`GET ${modulithEndpoint}`);
  const futureType = " FUTURE  KIND ";
  const shop = { displayName: "Shop", basePackage: "fixture.shop" };
  respondToHttpSend({
    body: JSON.stringify({
      sales: {
        ...shop,
        dependencies: [
          { target: "catalog", types: [futureType] },
          { target: "manual", types: ["DEFAULT"] },
        ],
      },
      catalog: { ...shop, dependencies: [] },
      manual: { ...shop, dependencies: [] },
    }),
  });
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const panel = requestPanel();
  await user.click(await panel.findByRole("button", { name: "1件を送信" }));
  const types = await panel.findByRole<HTMLSelectElement>("combobox", {
    name: "依存種別",
  });
  await user.selectOptions(
    types,
    within(types).getByRole("option", { name: "FUTURE KIND" }),
  );
  expect(types.value).toBe(futureType);
  expect(panel.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "salesShop",
    "catalogShop",
    futureType,
  ]);
});

test("多い依存をページで開き、絞り込みを変えたら先頭から表示する", async () => {
  attachEditor(`GET ${modulithEndpoint}`);
  const modules = Object.fromEntries(
    Array.from({ length: 14 }, (_, index) => [
      `target${String(index).padStart(2, "0")}`,
      {
        displayName: "Target",
        basePackage: "fixture.target",
        dependencies: [],
      },
    ]),
  );
  respondToHttpSend({
    body: JSON.stringify({
      ...modules,
      source: {
        displayName: "Source",
        basePackage: "fixture.source",
        dependencies: Object.keys(modules).map((target) => ({
          target,
          types: ["DEFAULT"],
        })),
      },
    }),
  });
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const panel = requestPanel();
  await user.click(await panel.findByRole("button", { name: "1件を送信" }));
  const table = await panel.findByRole("table");
  const previous = panel.getByRole<HTMLButtonElement>("button", {
    name: "前のページ",
  });
  const next = panel.getByRole<HTMLButtonElement>("button", {
    name: "次のページ",
  });
  expect(previous.disabled).toBe(true);
  expect(within(table).getAllByRole("row")).toHaveLength(13);
  await user.click(next);
  expect(next.disabled).toBe(true);
  expect(within(table).getAllByRole("row")).toHaveLength(3);
  expect(within(table).getByText("target13", { exact: true })).toBeDefined();
  await user.click(previous);
  expect(within(table).getByText("target00", { exact: true })).toBeDefined();
  await user.click(next);
  await user.selectOptions(
    panel.getByRole("combobox", { name: "モジュール" }),
    "target00",
  );
  expect(within(table).getAllByRole("row")).toHaveLength(2);
  expect(within(table).getByText("target00", { exact: true })).toBeDefined();
  expect(panel.queryByRole("button", { name: "次のページ" })).toBeNull();
});

test("モジュールのない応答では空の構成を示し、依存がないモジュールは選んで確認できる", async () => {
  attachEditor(`GET ${modulithEndpoint}`);
  respondToHttpSend({ body: "{}" });
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  const panel = requestPanel();
  await user.click(await panel.findByRole("button", { name: "1件を送信" }));
  expect(await panel.findByText("依存関係がありません。")).toBeDefined();
  expect(panel.getByText("0 モジュール · 0 / 0 件の依存関係")).toBeDefined();
  expect(panel.queryByRole("combobox")).toBeNull();

  await user.keyboard("{Escape}");
  respondToHttpSend({
    body: '{"manual":{"displayName":"Manual","basePackage":"fixture.manual","dependencies":[]}}',
  });
  await user.click(requestButton());
  const nextPanel = requestPanel();
  await user.click(await nextPanel.findByRole("button", { name: "1件を送信" }));
  await user.selectOptions(
    await nextPanel.findByRole("combobox", { name: "モジュール" }),
    "manual",
  );
  expect(nextPanel.getByText("fixture.manual", { exact: true })).toBeDefined();
  expect(nextPanel.getByText("依存関係がありません。")).toBeDefined();
});

test("送信中に本文を替えた後、前の Actuator 応答が届いても新しい確認画面に出さない", async () => {
  const pane = attachEditor(`GET ${modulithEndpoint}`);
  const pending = deferred<HttpResult>();
  const preview = invoke.getMockImplementation();
  invoke.mockImplementation((operation, ...args) =>
    operation === "httpSend"
      ? pending.promise
      : (preview?.(operation, ...args) ?? Promise.resolve(undefined)),
  );
  render(<RequestEditor />);
  const user = userEvent.setup();
  await user.click(requestButton());
  await user.click(
    await requestPanel().findByRole("button", { name: "1件を送信" }),
  );
  const edited = `GET ${modulithEndpoint}?new=1`;
  act(() => pane.setValue(edited));
  await user.click(requestButton());
  const panel = requestPanel();
  expect(await panel.findByText(edited)).toBeDefined();
  await act(() =>
    pending.resolve({
      kind: "response",
      status: 200,
      headers: [
        ["Content-Type", "application/vnd.spring-boot.actuator.v3+json"],
      ],
      truncated: false,
      body: modulithBody,
    }),
  );
  expect(panel.getByRole("button", { name: "1件を送信" })).toBeDefined();
  expect(panel.getByText(edited)).toBeDefined();
  expect(panel.queryByRole("table")).toBeNull();
  expect(callsFor("httpSend")).toHaveLength(1);
});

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
  ["モックを選ぶ", session, true],
  ["ファイルの URL でモックへ送る", session, false],
  ["ファイルの URL で別のセッションのモックへ直接送る", "カタログ", false],
] as const)(
  "%s場合は同じ JSON でも、実行中のアプリの依存関係として表示しない",
  async (_, owner, useMockDestination) => {
    const service = new Service(":memory:", () => {});
    try {
      connectRequestService(service);
      if (owner !== session)
        service.store.add({
          ...service.store.get(session),
          id: owner,
          name: owner,
          cwd: "/tree/catalog",
        });
      const mock = await service.api.httpMockStart(owner, {
        method: "GET",
        path: "/actuator/modulith",
        status: 200,
        body: modulithBody,
      });
      attachEditor(
        `GET ${useMockDestination ? modulithEndpoint : mock.origin + "/actuator/modulith"}`,
      );
      render(<RequestEditor />);
      const user = userEvent.setup();
      await user.click(requestButton());
      const panel = requestPanel();
      if (useMockDestination)
        await user.click(
          await panel.findByRole("radio", {
            name: "このセッションのローカル API モック",
          }),
        );
      await user.click(await panel.findByRole("button", { name: "1件を送信" }));
      expect(await panel.findByText("HTTP 200", { exact: true })).toBeDefined();
      expect(panel.getByText(modulithBody).closest("details")).toBeNull();
      expect(panel.queryByRole("table")).toBeNull();
      expect(
        panel.queryByText("この応答を Spring Modulith として表示"),
      ).toBeNull();
    } finally {
      cleanup();
      await service.shutdown();
      service.store.db.close();
    }
  },
);

test("モックの待ち受け中も別ポートの実サービスの応答から依存を表示する", async () => {
  await using live = await listenLoopback(
    createServer((_, response) => {
      response.setHeader(
        "Content-Type",
        "application/vnd.spring-boot.actuator.v3+json",
      );
      response.end(modulithBody);
    }),
    {
      host: "127.0.0.1",
      port: 0,
      timeoutMs: 2_000,
      description: "モックと同時に動く Actuator 応答用サーバー",
    },
  );
  const service = new Service(":memory:", () => {});
  try {
    connectRequestService(service);
    await service.api.httpMockStart(session, {
      method: "GET",
      path: "/actuator/modulith",
      status: 200,
      body: "{}",
    });
    attachEditor(`GET http://127.0.0.1:${live.port}/actuator/modulith`);
    render(<RequestEditor />);
    const user = userEvent.setup();
    await user.click(requestButton());
    const panel = requestPanel();
    await user.click(await panel.findByRole("button", { name: "1件を送信" }));
    const table = await panel.findByRole("table", {
      name: "応答の Spring Modulith 依存関係",
    });
    expect(
      within(table)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["sales注文", "catalog商品", "USES_COMPONENT"]);
  } finally {
    cleanup();
    await service.shutdown();
    service.store.db.close();
  }
});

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
