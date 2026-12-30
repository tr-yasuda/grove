// @vitest-environment jsdom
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
import type { SpringMvcCheckResult } from "../../../src/modules/java/javaHttpChecks.ts";
import { deferred } from "../../../test/deferred.ts";
import { openApiSharedParameters } from "../../../test/fixtures/openApiSharedParameters.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { useOpenApiOperations } from "./OpenApiOperations.tsx";
import { useJavaHttpDrafts } from "./JavaHttpDrafts.tsx";

const openApiTitle = "OpenAPI の操作";
const springTitle = "Spring MVC のエンドポイント";
const draftLabel = ".http 下書き";
const copyLabel = "下書きをコピー";
const localServerLabel = "ローカルサーバー URL";
const baseUrl = "http://localhost:4040/api";
const javaPath = "src/main/java/Orders.java";
const javaSource = [
  "class Orders {",
  '  @org.springframework.web.bind.annotation.GetMapping("/orders/{id}")',
  "  String get() { return null; }",
  "}",
].join("\n");
const draft = "GET http://localhost:4040/api/orders";
const invoke = vi.fn<Window["grove"]["invoke"]>();
const editing = { current: null as editor.IStandaloneCodeEditor | null };
let host: HTMLDivElement;
let clipboardDescriptor: PropertyDescriptor | undefined;
let model: editor.ITextModel | undefined;

function OpenApiEditor({ path = "openapi.json", enabled = true }) {
  const { toolbar, panel } = useOpenApiOperations(path, enabled, editing);
  return (
    <>
      {toolbar}
      {panel}
    </>
  );
}

function SpringEditor({ path = javaPath, enabled = true }) {
  const { toolbar, panel } = useJavaHttpDrafts(path, enabled, editing);
  return (
    <>
      {toolbar}
      {panel}
    </>
  );
}

beforeEach(() => {
  stubMonacoEnvironment();
  vi.stubGlobal("grove", { invoke });
  invoke.mockReset().mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
});

afterEach(() => {
  cleanup();
  editing.current?.dispose();
  model?.dispose();
  editing.current = null;
  model = undefined;
  host.remove();
  if (clipboardDescriptor)
    Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function attachEditor(value: string, readOnly = false) {
  model = editor.createModel(value);
  const pane = editor.create(host, {
    model,
    readOnly,
    minimap: { enabled: false },
    overviewRulerLanes: 0,
    dimension: { width: 640, height: 240 },
  });
  editing.current = pane;
  return pane;
}

function spec(paths: Record<string, unknown>) {
  return JSON.stringify({
    openapi: "3.1.0",
    servers: [{ url: "https://example.invalid/api" }],
    paths,
  });
}

function opener(title: string) {
  return screen.getByRole("button", { name: title });
}

function panel(title: string) {
  return within(screen.getByRole("region", { name: title }));
}

function operation(label: string) {
  return screen.getByRole("option", { name: label });
}

function installClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
}

test("未保存の OpenAPI からパスとクエリを入力して下書きをコピーし、入力や本文を更新する", async () => {
  const pane = attachEditor(spec({ "/old": { get: {} } }));
  const paths = {
    "/orders/{id}": {
      get: {
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
          {
            name: "q",
            in: "query",
            required: true,
            schema: { type: "string" },
          },
        ],
      },
    },
    "/orders": { post: {} },
  };
  const unsaved = spec(paths);
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  installClipboard(writeText);
  render(<OpenApiEditor />);
  act(() => pane.setValue(unsaved));

  await user.click(opener(openApiTitle));
  const select = panel(openApiTitle).getByRole("combobox", { name: "操作" });
  expect(select).toBe(document.activeElement);
  expect(screen.queryByRole("option", { name: "GET /old" })).toBeNull();
  await user.selectOptions(select, operation("GET /orders/{id}"));
  const server = panel(openApiTitle).getByRole("textbox", {
    name: localServerLabel,
  });
  const id = panel(openApiTitle).getByRole("textbox", { name: "パス id" });
  const query = panel(openApiTitle).getByRole("textbox", { name: "クエリ q" });
  const useEmpty = panel(openApiTitle).getByRole("checkbox", {
    name: "q に空文字を使う",
  });

  await user.type(id, "a/b");
  await user.type(query, "available & paid");
  expect(screen.queryByRole("textbox", { name: draftLabel })).toBeNull();
  await user.type(server, "https://example.invalid");
  expect(screen.getByText(/パスやパラメーターの形式を確認/)).toBeDefined();
  expect(screen.queryByRole("button", { name: copyLabel })).toBeNull();
  await user.clear(server);
  await user.type(server, ` ${baseUrl} `);
  const firstDraft =
    "GET http://localhost:4040/api/orders/a%2Fb?q=available%20%26%20paid";
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: draftLabel })
      .value,
  ).toBe(firstDraft);
  await user.click(screen.getByRole("button", { name: copyLabel }));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(firstDraft);
  expect(screen.getByRole("status").textContent).toBe(
    ".http ファイルに貼り付けてください。",
  );
  expect(invoke).not.toHaveBeenCalled();

  await user.clear(query);
  expect(screen.queryByRole("textbox", { name: draftLabel })).toBeNull();
  await user.click(useEmpty);
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "クエリ q" })
      .disabled,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: draftLabel })
      .value,
  ).toBe("GET http://localhost:4040/api/orders/a%2Fb?q=");
  expect(screen.getByRole("status").textContent).toBe("");
  await user.click(useEmpty);
  expect(screen.queryByRole("textbox", { name: draftLabel })).toBeNull();
  await user.selectOptions(select, operation("POST /orders"));
  expect(screen.queryByRole("textbox", { name: "パス id" })).toBeNull();
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: draftLabel })
      .value,
  ).toBe("POST http://localhost:4040/api/orders");
  await user.selectOptions(select, operation("GET /orders/{id}"));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "パス id" }).value,
  ).toBe("");
  expect(screen.queryByRole("textbox", { name: draftLabel })).toBeNull();
  expect(pane.getValue()).toBe(unsaved);

  act(() => pane.setValue(spec({ "/updated": { get: {} } })));
  expect(screen.queryByRole("region", { name: openApiTitle })).toBeNull();
  await user.click(opener(openApiTitle));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "操作" }),
    operation("GET /updated"),
  );
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: localServerLabel })
      .value,
  ).toBe("");
  expect(screen.queryByRole("option", { name: "GET /orders/{id}" })).toBeNull();
});

test("クリップボードを使えないときは下書きを選択し、遅い失敗で別の操作へフォーカスを移さない", async () => {
  attachEditor(spec({ "/orders": { get: {}, post: {} } }));
  const pending = deferred<void>();
  const writeText = vi
    .fn()
    .mockRejectedValueOnce(Error("Clipboard denied"))
    .mockReturnValueOnce(
      pending.promise.then(() => {
        throw Error("Clipboard denied");
      }),
    );
  const user = userEvent.setup();
  installClipboard(writeText);
  render(<OpenApiEditor />);
  await user.click(opener(openApiTitle));
  const select = screen.getByRole("combobox", { name: "操作" });
  await user.selectOptions(select, operation("GET /orders"));
  await user.type(
    screen.getByRole("textbox", { name: localServerLabel }),
    baseUrl,
  );
  await user.click(screen.getByRole("button", { name: copyLabel }));
  const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: draftLabel,
  });
  expect(document.activeElement).toBe(textarea);
  expect(textarea.value).toBe(draft);
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([
    0,
    draft.length,
  ]);
  expect(screen.getByRole("status").textContent).toMatch(
    /Ctrl\/Cmd\+C でコピー/,
  );

  await user.click(screen.getByRole("button", { name: copyLabel }));
  await user.selectOptions(select, operation("POST /orders"));
  await act(() => pending.resolve());
  expect(screen.getByRole("status").textContent).toBe("");
  expect(document.activeElement).toBe(select);
  expect(textarea.value).toBe("POST http://localhost:4040/api/orders");
  expect(writeText.mock.calls).toEqual([[draft], [draft]]);
});

test("下書きにできない操作と解決できないパスについて、具体的な理由を表示する", async () => {
  attachEditor(
    spec({
      "/trace": { trace: {} },
      "/private": { get: { security: [{ apiKey: [] }] } },
      "/required-body": {
        post: { requestBody: { required: true, content: {} } },
      },
      "/missing-param/{id}": { get: {} },
      "/ref-param": {
        get: { parameters: [{ $ref: "external.yaml#/parameter" }] },
      },
      "/ref-path": { $ref: "external.yaml#/path" },
    }),
  );
  render(<OpenApiEditor />);
  const user = userEvent.setup();
  await user.click(opener(openApiTitle));
  const area = panel(openApiTitle);
  const select = area.getByRole("combobox", { name: "操作" });
  await user.click(area.getByText("解決できないパス定義"));
  expect(area.getByRole("listitem").textContent).toBe("/ref-path");
  for (const [label, message] of [
    ["TRACE /trace", /HTTP メソッドは .http から送信できません/],
    ["GET /private", /認証が必要/],
    ["POST /required-body", /本文が必要/],
    ["GET /missing-param/{id}", /パラメーターを下書きに変換できません/],
    ["GET /ref-param", /必要な定義をこのファイル内で解決できません/],
  ] as const) {
    await user.selectOptions(select, operation(label));
    expect(area.getByText(message)).toBeDefined();
    expect(area.queryByRole("textbox", { name: localServerLabel })).toBeNull();
    expect(area.queryByRole("button", { name: copyLabel })).toBeNull();
  }
  const section = screen.getByRole("region", { name: openApiTitle });
  fireEvent.keyDown(section, { key: "a" });
  fireEvent.keyDown(section, { key: "Escape", isComposing: true });
  expect(section.isConnected).toBe(true);
  select.focus();
  await user.keyboard("{Escape}");
  expect(section.isConnected).toBe(false);
  expect(opener(openApiTitle)).toBe(document.activeElement);
  await user.click(opener(openApiTitle));
  expect(screen.getByRole("combobox", { name: "操作" })).toBeDefined();
  await user.click(opener(openApiTitle));
  expect(screen.queryByRole("region", { name: openApiTitle })).toBeNull();
  expect(opener(openApiTitle)).toBe(document.activeElement);
});

test.each([
  ["構文エラー", "{", /OpenAPI 3.1 の JSON または YAML として/, true],
  ["本文容量", " ".repeat(512 * 1024 + 1), /512 KiB/, true],
  [
    "操作件数",
    JSON.stringify(openApiSharedParameters(2_049, 0)),
    /操作と未解決のパスが/,
    true,
  ],
  [
    "展開後のパラメーター件数",
    JSON.stringify(openApiSharedParameters(164, 100)),
    /参照を展開したパラメーターが/,
    true,
  ],
  ["操作なし", spec({}), /操作が見つかりません/, false],
])(
  "%sを操作一覧の代わりに表示し、どの入力が必要か分かる",
  async (_, source, message, alert) => {
    attachEditor(source);
    render(<OpenApiEditor />);
    const user = userEvent.setup();
    await user.click(opener(openApiTitle));
    const section = screen.getByRole("region", { name: openApiTitle });
    const area = within(section);
    expect(
      alert
        ? area.getByRole("alert").textContent
        : area.getByText(message).textContent,
    ).toMatch(message);
    expect(area.queryByRole("combobox")).toBeNull();
    expect(section).toBe(document.activeElement);
    await user.click(area.getByRole("button", { name: "閉じる" }));
    expect(opener(openApiTitle)).toBe(document.activeElement);
    expect(section.isConnected).toBe(false);
  },
);

test("OpenAPI と Spring MVC は比較画面や種類の異なるファイルでは開かず、本文が揃ってから一覧を用意する", async () => {
  const openApi = render(<OpenApiEditor path="README.md" />);
  expect(screen.queryByRole("button", { name: openApiTitle })).toBeNull();
  openApi.rerender(<OpenApiEditor enabled={false} />);
  expect(screen.queryByRole("button", { name: openApiTitle })).toBeNull();
  openApi.rerender(<OpenApiEditor />);
  const spring = render(<SpringEditor path="README.md" />);
  expect(screen.queryByRole("button", { name: springTitle })).toBeNull();
  spring.rerender(<SpringEditor path="module-info.java" />);
  expect(screen.queryByRole("button", { name: springTitle })).toBeNull();
  spring.rerender(<SpringEditor enabled={false} />);
  expect(screen.queryByRole("button", { name: springTitle })).toBeNull();
  spring.rerender(<SpringEditor />);
  const user = userEvent.setup();
  await user.click(opener(openApiTitle));
  await user.click(opener(springTitle));
  const pane = attachEditor(spec({}), true);
  await user.click(opener(openApiTitle));
  await user.click(opener(springTitle));
  act(() => {
    pane.updateOptions({ readOnly: false });
    pane.setModel(null);
  });
  await user.click(opener(openApiTitle));
  await user.click(opener(springTitle));
  expect(screen.queryByRole("region", { name: openApiTitle })).toBeNull();
  expect(screen.queryByRole("region", { name: springTitle })).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

test("Java の未保存のマッピングを開き、宣言行へ移動してエンコード済みの下書きを得る", async () => {
  const pane = attachEditor(javaSource.replace("/orders/{id}", "/old"));
  const result = deferred<SpringMvcCheckResult>();
  invoke.mockReturnValueOnce(result.promise);
  render(<SpringEditor />);
  act(() => pane.setValue(javaSource));
  const user = userEvent.setup();

  await user.click(opener(springTitle));
  const area = panel(springTitle);
  expect(area.getByRole("status").textContent).toBe("宣言を調べています…");
  expect(invoke.mock.calls).toEqual([
    ["springMvcEndpoints", expect.any(String), javaSource, "Orders.java"],
  ]);
  await act(() =>
    result.resolve({
      kind: "endpoints",
      endpoints: [{ line: 2, method: "GET", path: "/orders/{id}" }],
    }),
  );
  const select = area.getByRole("combobox", { name: "エンドポイント" });
  expect(document.activeElement).toBe(select);
  await user.selectOptions(select, operation("GET /orders/{id}（2 行）"));
  await user.click(area.getByRole("button", { name: "宣言へ移動" }));
  expect(pane.getPosition()).toEqual({ lineNumber: 2, column: 3 });
  expect(pane.hasTextFocus()).toBe(true);
  await user.type(
    area.getByRole("textbox", { name: localServerLabel }),
    baseUrl,
  );
  await user.type(area.getByRole("textbox", { name: "パス id" }), "a/b");
  expect(
    area.getByRole<HTMLTextAreaElement>("textbox", { name: draftLabel }).value,
  ).toBe("GET http://localhost:4040/api/orders/a%2Fb");
  expect(pane.getValue()).toBe(javaSource);
  expect(invoke).toHaveBeenCalledTimes(1);

  const section = screen.getByRole("region", { name: springTitle });
  fireEvent.keyDown(section, { key: "a" });
  fireEvent.keyDown(section, { key: "Escape", isComposing: true });
  expect(section.isConnected).toBe(true);
  select.focus();
  await user.keyboard("{Escape}");
  expect(section.isConnected).toBe(false);
  expect(opener(springTitle)).toBe(document.activeElement);
});

test.each([
  [
    "宣言なし",
    { kind: "endpoints", endpoints: [] },
    /明示インポートとパス/,
    false,
  ],
  ["構文エラー", { kind: "syntax" }, /構文検査で問題を確認/, true],
  ["本文容量", { kind: "tooLarge" }, /本文は 512 KiB/, true],
  ["エンドポイント件数", { kind: "tooMany" }, /256 件まで/, true],
  ["同時実行上限", { kind: "busy" }, /別の解析が終了してから/, true],
  ["解析中断", { kind: "cancelled" }, /解析を中断しました/, true],
  ["JDK の起動失敗", Error("java unavailable"), /JDK 17 以降の java/, true],
] as const)(
  "%sのときは Java の下書きの代わりに確認事項を表示する",
  async (_, result, message, alert) => {
    attachEditor(javaSource);
    if (result instanceof Error) invoke.mockRejectedValueOnce(result);
    else invoke.mockResolvedValueOnce(result);
    render(<SpringEditor />);
    const user = userEvent.setup();
    await user.click(opener(springTitle));
    const area = panel(springTitle);
    expect(
      alert
        ? (await area.findByRole("alert")).textContent
        : (await area.findByText(message)).textContent,
    ).toMatch(message);
    expect(area.queryByRole("combobox")).toBeNull();
    await user.click(area.getByRole("button", { name: "閉じる" }));
    expect(opener(springTitle)).toBe(document.activeElement);
    expect(screen.queryByRole("region", { name: springTitle })).toBeNull();
  },
);

test("Java の本文が512 KiBを超えるときはコンパイラーを起動しない", async () => {
  attachEditor(" ".repeat(512 * 1024 + 1));
  render(<SpringEditor />);
  await userEvent.setup().click(opener(springTitle));
  expect(panel(springTitle).getByRole("alert").textContent).toMatch(/512 KiB/);
  expect(invoke).not.toHaveBeenCalled();
});

test.each(["本文を編集", "モデルを切り替え", "開いたボタンを再度押下"])(
  "Java の解析中に%sすると取り消しを送り、遅い応答を表示しない",
  async (event) => {
    const pane = attachEditor(javaSource);
    const pending = deferred<SpringMvcCheckResult>();
    invoke
      .mockReturnValueOnce(
        pending.promise.then((result) => {
          if (event === "本文を編集") throw Error("IPC unavailable");
          return result;
        }),
      )
      .mockRejectedValueOnce(Error("IPC unavailable"));
    render(<SpringEditor />);
    const user = userEvent.setup();
    await user.click(opener(springTitle));
    const started = invoke.mock.calls[0];
    expect(started).toEqual([
      "springMvcEndpoints",
      expect.any(String),
      javaSource,
      "Orders.java",
    ]);

    const replacement =
      event === "モデルを切り替え"
        ? editor.createModel("class Other {}")
        : undefined;
    try {
      if (replacement) act(() => pane.setModel(replacement));
      else if (event === "本文を編集")
        act(() => pane.setValue("class Other {}"));
      else await user.click(opener(springTitle));

      expect(invoke.mock.calls).toEqual([
        started,
        ["cancelSpringMvcEndpoints", started[1]],
      ]);
      await act(() =>
        pending.resolve({
          kind: "endpoints",
          endpoints: [{ line: 2, method: "GET", path: "/orders/{id}" }],
        }),
      );
      expect(screen.queryByRole("region", { name: springTitle })).toBeNull();
    } finally {
      replacement?.dispose();
    }
  },
);

test("OpenFeign ではパスのスラッシュを区切りとして展開し、クエリも入力してから URL を組み立てる", async () => {
  attachEditor(javaSource);
  invoke.mockResolvedValueOnce({
    kind: "endpoints",
    endpoints: [
      {
        line: 2,
        method: "GET",
        path: "/catalog/{id}",
        parameters: [
          { name: "id", location: "path", type: "string" },
          { name: "filter", location: "query", type: "string" },
        ],
      },
    ],
  });
  render(<SpringEditor />);
  const user = userEvent.setup();
  const title = "OpenFeign の HTTP 下書き";
  await user.click(opener(title));
  const area = panel(title);
  const select = await area.findByRole("combobox", {
    name: "クライアントメソッド",
  });
  await user.selectOptions(select, operation("GET /catalog/{id}（2 行）"));
  expect(area.getByText(/スラッシュは区切り/)).toBeTruthy();
  const localUrl = area.getByRole("textbox", { name: localServerLabel });
  expect((localUrl as HTMLInputElement).value).toBe("");
  await user.type(localUrl, "https://products.example.invalid");
  await user.type(area.getByRole("textbox", { name: "パス id" }), "a/b");
  await user.type(
    area.getByRole("textbox", { name: "クエリ filter" }),
    "red & blue",
  );
  expect(area.queryByRole("textbox", { name: draftLabel })).toBeNull();

  await user.clear(localUrl);
  await user.type(localUrl, baseUrl);
  expect(
    area.getByRole<HTMLTextAreaElement>("textbox", { name: draftLabel }).value,
  ).toBe("GET http://localhost:4040/api/catalog/a/b?filter=red%20%26%20blue");
  expect(invoke.mock.calls).toEqual([
    ["openFeignEndpoints", expect.any(String), javaSource, "Orders.java"],
  ]);
});

test("OpenFeign の読み取り中に Spring MVC を開くと古い応答で候補を上書きしない", async () => {
  attachEditor(javaSource);
  const delayed = deferred<unknown>();
  invoke.mockImplementation(async (operation) => {
    if (operation === "openFeignEndpoints") return delayed.promise;
    if (operation === "springMvcEndpoints")
      return {
        kind: "endpoints",
        endpoints: [{ line: 2, method: "GET", path: "/mvc" }],
      };
  });
  render(<SpringEditor />);
  const user = userEvent.setup();
  const title = "OpenFeign の HTTP 下書き";
  await user.click(opener(title));
  expect(panel(title).getByRole("status").textContent).toBe(
    "宣言を調べています…",
  );
  await user.click(opener(springTitle));
  const area = panel(springTitle);
  await area.findByRole("option", { name: "GET /mvc（2 行）" });
  await act(() =>
    delayed.resolve({
      kind: "endpoints",
      endpoints: [{ line: 2, method: "GET", path: "/old", parameters: [] }],
    }),
  );
  expect(area.queryByRole("option", { name: "GET /old（2 行）" })).toBeNull();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(invoke.mock.calls).toContainEqual([
    "cancelOpenFeignEndpoints",
    invoke.mock.calls[0]?.[1],
  ]);
  await user.keyboard("{Escape}");
  expect(opener(springTitle)).toBe(document.activeElement);
});

test("Jakarta REST は宣言ごとに選べ、同じパスの候補と必要なヘッダーを案内する", async () => {
  attachEditor(javaSource);
  invoke.mockResolvedValueOnce({
    kind: "endpoints",
    endpoints: [
      {
        line: 2,
        method: "GET",
        path: "/catalog/{id}",
        declaration: "Catalog.plain",
        produces: false,
        consumes: false,
        sharedRoute: true,
      },
      {
        line: 3,
        method: "GET",
        path: "/catalog/{id}",
        declaration: "Catalog.json",
        produces: true,
        consumes: true,
        sharedRoute: true,
      },
    ],
  });
  render(<SpringEditor />);
  const user = userEvent.setup();
  const title = "Jakarta REST の HTTP 下書き";
  await user.click(opener(title));
  const area = panel(title);
  const select = await area.findByRole("combobox", { name: "エンドポイント" });
  await user.selectOptions(
    select,
    operation("Catalog.plain · GET /catalog/{id}（2 行）"),
  );
  expect(area.getByText(/同じ HTTP メソッドとパス/)).toBeTruthy();
  expect(area.getByText(/Accept.*Content-Type/)).toBeTruthy();
  await user.selectOptions(
    select,
    operation("Catalog.json · GET /catalog/{id}（3 行）"),
  );
  expect(area.getByText(/同じ HTTP メソッドとパス/)).toBeTruthy();
  expect(area.getByText(/Accept.*Content-Type/)).toBeTruthy();
  const base = area.getByRole("textbox", { name: localServerLabel });
  expect(base.getAttribute("aria-describedby")).toBeTruthy();
  fireEvent.change(base, {
    target: { value: "http://127.0.0.1:8080/shop/api/" },
  });
  const id = area.getByRole("textbox", { name: "パス id" });
  fireEvent.change(id, { target: { value: "a/b" } });
  expect(area.queryByRole("textbox", { name: draftLabel })).toBeNull();
  fireEvent.change(id, { target: { value: "日本 語+" } });
  expect(
    area.getByRole<HTMLTextAreaElement>("textbox", { name: draftLabel }).value,
  ).toBe(
    "GET http://127.0.0.1:8080/shop/api/catalog/%E6%97%A5%E6%9C%AC%20%E8%AA%9E%2B",
  );
  expect(invoke.mock.calls).toEqual([
    ["jakartaRestEndpoints", expect.any(String), javaSource, "Orders.java"],
  ]);
});

test.each([
  [
    "OpenFeign",
    "候補がない",
    { kind: "endpoints", endpoints: [] },
    /@FeignClient.*マッピング.*明示インポート.*パス/,
  ],
  [
    "Jakarta REST",
    "候補がない",
    { kind: "endpoints", endpoints: [] },
    /jakarta\.ws\.rs .*公開メソッド.*@Path.*\.http に直接記述/,
  ],
  [
    "Jakarta REST",
    "宣言が上限を超えた",
    { kind: "tooMany" },
    /宣言は 256 件まで/,
  ],
] as const)(
  "%s で%sときは下書きの代わりに確認事項を表示する",
  async (source, _, result, message) => {
    attachEditor(javaSource);
    invoke.mockResolvedValueOnce(result);
    render(<SpringEditor />);
    const title = `${source} の HTTP 下書き`;
    await userEvent.setup().click(opener(title));
    const area = panel(title);
    const notice =
      result.kind === "tooMany"
        ? await area.findByRole("alert")
        : await area.findByText(message);
    expect(notice.textContent).toMatch(message);
    expect(area.queryByRole("combobox")).toBeNull();
    expect(area.queryByRole("button", { name: copyLabel })).toBeNull();
  },
);

test("Jakarta REST の宣言を切り替えると選んだ宣言に対応するヘッダーだけを案内する", async () => {
  attachEditor(javaSource);
  invoke.mockResolvedValueOnce({
    kind: "endpoints",
    endpoints: [
      {
        line: 2,
        declaration: "Orders.list",
        method: "GET",
        path: "/orders",
        produces: true,
        consumes: false,
        sharedRoute: false,
      },
      {
        line: 3,
        declaration: "Orders.add",
        method: "POST",
        path: "/orders",
        produces: false,
        consumes: true,
        sharedRoute: false,
      },
      {
        line: 4,
        declaration: "Orders.edit",
        method: "PUT",
        path: "/orders/{id}",
        produces: true,
        consumes: true,
        sharedRoute: false,
      },
      {
        line: 5,
        declaration: "Orders.remove",
        method: "DELETE",
        path: "/orders/{id}",
        produces: false,
        consumes: false,
        sharedRoute: false,
      },
    ],
  });
  render(<SpringEditor />);
  const user = userEvent.setup();
  const title = "Jakarta REST の HTTP 下書き";
  await user.click(opener(title));
  const area = panel(title);
  const select = await area.findByRole("combobox", { name: "エンドポイント" });
  await user.selectOptions(
    select,
    operation("Orders.list · GET /orders（2 行）"),
  );
  expect(area.getByText(/Accept \(@Produces\)/)).toBeTruthy();
  expect(area.queryByText(/Content-Type|同じ HTTP メソッド/)).toBeNull();
  await user.selectOptions(
    select,
    operation("Orders.add · POST /orders（3 行）"),
  );
  expect(area.getByText(/Content-Type \(@Consumes\)/)).toBeTruthy();
  expect(area.queryByText(/Accept|同じ HTTP メソッド/)).toBeNull();
  await user.selectOptions(
    select,
    operation("Orders.edit · PUT /orders/{id}（4 行）"),
  );
  expect(area.getByText(/Accept.*Content-Type/)).toBeTruthy();
  expect(area.queryByText(/同じ HTTP メソッド/)).toBeNull();
  await user.selectOptions(
    select,
    operation("Orders.remove · DELETE /orders/{id}（5 行）"),
  );
  expect(area.getByRole("textbox", { name: "パス id" })).toBeTruthy();
  expect(area.queryByText(/Accept|Content-Type|同じ HTTP メソッド/)).toBeNull();
});
