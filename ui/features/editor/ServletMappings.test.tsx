// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import type { ServletMappings } from "../../../src/modules/java/servlet/descriptor.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor, type OpenEditorLocation } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "orders-session";
const path = "src/main/webapp/WEB-INF/web.xml";
const title = "Servlet マッピング";
const source = "<web-app/>";
const position = { line: 1, column: 1 };
const pattern = { ...position, value: "/orders" };
const empty: ServletMappings = { kind: "mappings", rows: [] };
const mappings = {
  kind: "mappings",
  rows: [
    {
      position,
      pattern,
      patternKind: "exact",
      duplicatePattern: false,
      mappingName: { ...position, value: "orders" },
      servlet: {
        kind: "declared",
        name: { ...position, value: "orders" },
        target: {
          kind: "class",
          entry: { ...position, value: "example.Orders" },
        },
      },
    },
  ],
} satisfies ServletMappings;
const location = {
  session,
  path: "src/main/java/example/Orders.java",
  line: 3,
  column: 1,
};
const resolved = {
  ...mappings,
  java: {
    kind: "resolved",
    classes: [{ name: "example.Orders", kind: "found", location }],
  },
};

function mount(
  openLocation: OpenEditorLocation = vi.fn().mockResolvedValue(true),
  file = path,
  after = source,
) {
  render(
    <SnippetLibrary>
      <FileEditor
        session={session}
        path={file}
        after={after}
        onSave={async () => {}}
        openLocation={openLocation}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>,
  );
}

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  stubMonacoEnvironment();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("編集中の文書に前の版の検索結果を書き戻さず、新しい本文で再検索する", async () => {
  const pending = deferred<unknown>();
  const inspect = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(empty);
  const cancel = vi.fn();
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "servletMappings") return inspect(...args);
      if (operation === "cancelServletMappings") cancel(...args);
    },
    on: () => () => {},
  });
  const open = vi.fn();
  mount(open);
  await screen.findByText("保存済み");
  const opener = screen.getByRole("button", { name: title });
  fireEvent.click(opener);
  expect(screen.getByRole("searchbox", { name: "マッピングを検索" })).toBe(
    document.activeElement,
  );
  const draft = "<web-app>\n</web-app>";
  act(() => editor.getEditors()[0].getModel()?.setValue(draft));
  expect(cancel).toHaveBeenCalledWith(session, inspect.mock.calls[0][2]);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  await act(async () => pending.resolve(resolved));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  fireEvent.click(opener);
  await screen.findByText("Servlet マッピングがありません。");
  expect(inspect).toHaveBeenLastCalledWith(
    session,
    path,
    expect.any(String),
    draft,
    false,
  );
  expect(open).not.toHaveBeenCalled();
});

test("検索を絞り、移動失敗を表示し、変換中の Escape ではパネルを保持する", async () => {
  vi.stubGlobal("grove", {
    invoke: async (operation: string) =>
      operation === "servletMappings" ? resolved : undefined,
    on: () => () => {},
  });
  const open = vi.fn().mockRejectedValue(Error("外部の編集"));
  mount(open);
  await screen.findByText("保存済み");
  const opener = screen.getByRole("button", { name: title });
  fireEvent.click(opener);
  const panel = within(screen.getByRole("region", { name: title }));
  const search = panel.getByRole("searchbox", { name: "マッピングを検索" });
  await panel.findByRole("button", { name: /Java ソース候補.*Orders\.java/ });
  fireEvent.change(search, { target: { value: "other" } });
  expect(panel.queryByRole("button", { name: /Java ソース候補/ })).toBeNull();
  expect(panel.getByText("一致するマッピングがありません。")).toBeTruthy();
  fireEvent.change(search, { target: { value: "EXAMPLE.ORDERS" } });
  expect(panel.getByRole("button", { name: /\/orders/ })).toBeTruthy();
  fireEvent.keyDown(search, { key: "Escape", isComposing: true });
  expect(screen.getByRole("region", { name: title })).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: /Java ソース候補/ }));
  expect(open).toHaveBeenCalledWith(
    location,
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect((await panel.findByRole("alert")).textContent).toContain(
    "Java の宣言を開けませんでした",
  );
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(opener).toBe(document.activeElement);
});

test("JDK や記述子を確認するための状態を表示し、Java の候補へのボタンを出さない", async () => {
  const failures = [
    [{ kind: "syntax" }, /XML の構文/],
    [{ kind: "doctype" }, /DOCTYPE/],
    [{ kind: "notWebApp" }, /web-app の名前空間/],
    [{ kind: "tooLarge" }, /512 KiB/],
    [{ kind: "tooMany" }, /512 件/],
    [{ ...mappings, java: { kind: "jdk" } }, /JDK 17/],
    [{ ...mappings, java: { kind: "outsideRoot" } }, /src\/main\/webapp/],
    [{ ...mappings, java: { kind: "sourceChanged" } }, /保存版が変わりました/],
    [
      { ...mappings, java: { kind: "projectTooLarge" } },
      /Java ソースが検索の上限/,
    ],
    [{ ...mappings, java: { kind: "timeout" } }, /時間内/],
    [{ ...mappings, java: { kind: "outputLimit" } }, /解析結果が上限/],
    [{ ...mappings, java: { kind: "incomplete" } }, /読み込みと構文/],
    [{ ...mappings, java: { kind: "busy" } }, /混み合っています/],
    [{ ...mappings, java: { kind: "cancelled" } }, /取り消しました/],
    [{ ...mappings, java: { kind: "failed" } }, /JDK と作業ツリー/],
  ] as const;
  const inspect = vi.fn();
  for (const [result] of failures) inspect.mockResolvedValueOnce(result);
  inspect.mockRejectedValueOnce(Error("IPC"));
  vi.stubGlobal("grove", {
    invoke: async (operation: string) =>
      operation === "servletMappings" ? inspect() : undefined,
    on: () => () => {},
  });
  mount();
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: title }));
  const panel = within(screen.getByRole("region", { name: title }));
  for (const [, message] of failures) {
    expect(await panel.findByText(message)).toBeTruthy();
    expect(panel.queryByRole("button", { name: /Java ソース候補/ })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "再検索" }));
  }
  expect(await panel.findByText(/マッピングを読み込めません/)).toBeTruthy();
});

test("Java の解析中も XML の検索と行移動ができ、閉じたパネルに結果を書き戻さない", async () => {
  const pending = deferred<unknown>();
  const inspect = vi
    .fn()
    .mockResolvedValueOnce({
      ...mappings,
      rows: [{ ...mappings.rows[0], position: { line: 2, column: 1 } }],
      java: { kind: "notRequested" },
    })
    .mockReturnValueOnce(pending.promise);
  const cancel = vi.fn();
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "servletMappings") return inspect(...args);
      if (operation === "cancelServletMappings") cancel(...args);
    },
    on: () => () => {},
  });
  mount(undefined, path, "<web-app>\n</web-app>");
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: title }));
  const panel = within(screen.getByRole("region", { name: title }));
  await panel.findByText(/Java ソース候補を検索しています/);
  fireEvent.change(panel.getByRole("searchbox"), {
    target: { value: "/orders" },
  });
  const pane = editor.getEditors()[0];
  expect(pane.getPosition()?.lineNumber).toBe(1);
  fireEvent.click(panel.getByRole("button", { name: /\/orders/ }));
  expect(pane.getPosition()).toEqual({
    lineNumber: 2,
    column: 1,
  });
  expect(inspect.mock.calls.map((args) => args[4])).toEqual([false, true]);
  fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
  await act(async () => pending.resolve(resolved));
  expect(cancel).toHaveBeenCalledWith(session, inspect.mock.calls[1][2]);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

test("Java の移動中に同じ候補を選び直しても検証を重ねない", async () => {
  const pending = deferred<boolean>();
  const open = vi.fn<OpenEditorLocation>(() => pending.promise);
  vi.stubGlobal("grove", {
    invoke: async (operation: string) =>
      operation === "servletMappings" ? resolved : undefined,
    on: () => () => {},
  });
  mount(open);
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: title }));
  const candidate = await screen.findByRole("button", {
    name: /Java ソース候補/,
  });
  fireEvent.click(candidate);
  expect(candidate.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(candidate);
  expect(open).toHaveBeenCalledTimes(1);
  const signal = open.mock.calls[0][2];
  expect(signal.aborted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /\/orders/ }));
  expect(signal.aborted).toBe(true);
  expect(candidate.getAttribute("aria-disabled")).toBe("true");
  await act(async () => pending.resolve(false));
  expect(candidate.getAttribute("aria-disabled")).toBe("false");
});

test("ルート、重複、未解決、JSP と、不正な宣言の理由を区別して表示する", async () => {
  const name = { ...position, value: "orders" };
  const base = { ...mappings.rows[0] };
  const rows: Extract<ServletMappings, { kind: "mappings" }>["rows"] = [
    {
      ...base,
      pattern: { ...position, value: "" },
      patternKind: "root",
      duplicatePattern: true,
    },
    {
      ...base,
      pattern: { ...position, column: 2, value: "/" },
      patternKind: "default",
      servlet: { kind: "missing" },
    },
    {
      ...base,
      pattern: { ...position, column: 3, value: "broken\npattern" },
      patternKind: "invalid",
      servlet: { kind: "duplicate" },
    },
    {
      ...base,
      pattern: undefined,
      patternKind: "missing",
      mappingName: undefined,
      servlet: { kind: "invalidName" },
    },
    { ...base, servlet: { kind: "invalidDeclaration" } },
    {
      ...base,
      servlet: { kind: "declared", name, target: { kind: "missing" } },
    },
    {
      ...base,
      servlet: { kind: "declared", name, target: { kind: "invalid" } },
    },
    {
      ...base,
      servlet: {
        kind: "declared",
        name,
        target: { kind: "invalidClass", entry: { ...position, value: "../a" } },
      },
    },
    {
      ...base,
      servlet: {
        kind: "declared",
        name,
        target: {
          kind: "invalidJsp",
          entry: { ...position, value: "bad.jsp" },
        },
      },
    },
    {
      ...base,
      servlet: {
        kind: "declared",
        name,
        target: { kind: "jsp", entry: { ...position, value: "/view.jsp" } },
      },
    },
    {
      ...base,
      servlet: {
        kind: "declared",
        name,
        target: {
          kind: "class",
          entry: { ...position, value: "example.External" },
        },
      },
    },
  ];
  vi.stubGlobal("grove", {
    invoke: async (operation: string) =>
      operation === "servletMappings"
        ? {
            kind: "mappings",
            rows: rows.map((row, index) => ({
              ...row,
              position: { ...row.position, line: index + 1 },
            })),
            java: {
              kind: "resolved",
              classes: [
                { name: "example.Orders", kind: "ambiguous" },
                { name: "example.External", kind: "missing" },
              ],
            },
          }
        : undefined,
    on: () => () => {},
  });
  mount();
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: title }));
  const panel = within(screen.getByRole("region", { name: title }));
  expect(
    await panel.findByRole("button", { name: /空文字（コンテキストルート）/ }),
  ).toBeTruthy();
  for (const message of [
    "重複する URL パターン",
    "既定の Servlet",
    "無効な URL パターン",
    "URL パターンがありません",
    "この web.xml には宣言がありません",
    "同名の Servlet 宣言が複数あります",
    "無効な servlet-name",
    "Servlet 宣言の名前の指定が複数あります",
    "この宣言にはクラスや JSP の指定がありません",
    "クラスと JSP の指定を確認してください",
    "無効なクラス名",
    "無効な JSP のパス",
    "JSP",
    "同じモジュールに同名の Java 型が複数あります。",
    "同じモジュールに Java ソースが見つかりません。",
  ]) {
    expect(panel.getByText(message, { exact: true })).toBeTruthy();
  }
  expect(panel.queryByRole("button", { name: /Java ソース候補/ })).toBeNull();
});

test("web.xml を開いたままにすると XML の修正に応じて診断が消える", async () => {
  vi.stubGlobal("grove", { invoke: async () => ({ tabSize: 2 }) });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    mount(undefined, path, "<web-app></other>");
  });
  const model = editor
    .getModels()
    .find((model) => model.getValue() === "<web-app></other>")!;
  const diagnostics = () =>
    editor.getModelMarkers({ resource: model.uri, owner: "grove" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(diagnostics()).toMatchObject([
    { startLineNumber: 1, message: expect.stringContaining("web-app") },
  ]);
  act(() => model.setValue(source));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(diagnostics()).toEqual([]);
});
