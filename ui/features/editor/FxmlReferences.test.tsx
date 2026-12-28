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
import { deferred } from "../../../test/deferred.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor, type OpenEditorLocation } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "fxml-session";
const path = "src/main/resources/order.fxml";
const source =
  '<Pane xmlns:fx="http://javafx.com/fxml/1" fx:controller="example.OrderController"/>';
const title = "FXML の参照";
const location = {
  session,
  path: "src/main/java/example/OrderController.java",
  version: "a".repeat(64),
  line: 5,
  column: 1,
};
const references = {
  kind: "references",
  controller: "example.OrderController",
  location,
  actions: [],
} as const;

function renderFxml(openLocation: OpenEditorLocation, after = source) {
  render(
    <SnippetLibrary>
      <FileEditor
        session={session}
        path={path}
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
  vi.unstubAllGlobals();
});

it("FXML の参照から完全修飾名に対応する Java の宣言を開く", async () => {
  const invoke = vi.fn(async (operation: string) =>
    operation === "fxmlReferences" ? references : undefined,
  );
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  const openLocation = vi.fn().mockResolvedValue(true);
  renderFxml(openLocation);
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: title }));
  const panel = screen.getByRole("region", { name: title });
  fireEvent.click(
    await within(panel).findByRole("button", {
      name: /example.OrderController.*OrderController.java/,
    }),
  );
  expect(invoke).toHaveBeenCalledWith(
    "fxmlReferences",
    session,
    path,
    expect.any(String),
    source,
  );
  expect(openLocation).toHaveBeenCalledWith(
    location,
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

it("編集中に届いた古い参照を捨てて、新しい本文で検索する", async () => {
  const pending = deferred<unknown>();
  const inspect = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({
      ...references,
      actions: [
        { kind: "ambiguous", element: "Button", id: null, name: "draft" },
      ],
    });
  const cancel = vi.fn();
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "fxmlReferences") return inspect(...args);
      if (operation === "cancelFxmlReferences") {
        cancel(...args);
        throw Error("renderer reloaded");
      }
    },
    on: () => () => {},
  });
  const openLocation = vi.fn().mockResolvedValue(false);
  renderFxml(openLocation);
  await screen.findByText("保存済み");
  const opener = screen.getByRole("button", { name: title });
  fireEvent.click(opener);
  expect(
    within(
      screen.getByRole("region", { name: title }),
    ).getByRole<HTMLButtonElement>("button", {
      name: "再検索",
    }).disabled,
  ).toBe(true);
  const draft = source.replace("/>", ' onAction="#draft"/>');
  act(() => editor.getEditors()[0]?.getModel()?.setValue(draft));
  expect(cancel).toHaveBeenCalledWith(session, inspect.mock.calls[0][2]);
  await act(async () => pending.resolve(references));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(openLocation).not.toHaveBeenCalled();

  fireEvent.click(opener);
  const panel = screen.getByRole("region", { name: title });
  expect(
    await within(panel).findByText("同名のメソッドが複数あります。"),
  ).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: /#draft/ })).toBeNull();
  expect(inspect).toHaveBeenLastCalledWith(
    session,
    path,
    expect.any(String),
    draft,
  );

  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(panel.isConnected).toBe(true);
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
});

it("検索の失敗を表示し、閉じた後に古い移動の失敗を表示しない", async () => {
  const invoke = vi.fn(async (operation: string) => {
    if (operation === "fxmlReferences") return references;
  });
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  const movement = deferred<boolean>();
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockRejectedValueOnce(Error("unreadable"))
    .mockReturnValueOnce(movement.promise);
  renderFxml(openLocation);
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: title }));
  const panel = screen.getByRole("region", { name: title });
  const candidate = await within(panel).findByRole("button", {
    name: /example.OrderController.*OrderController.java/,
  });
  fireEvent.click(candidate);
  expect((await within(panel).findByRole("alert")).textContent).toContain(
    "宣言を開けませんでした。",
  );
  fireEvent.click(candidate);
  const [, , signal, report] = openLocation.mock.calls[1];
  fireEvent.click(within(panel).getByRole("button", { name: "閉じる" }));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    report?.("古い移動の失敗");
    movement.resolve(false);
  });
  expect(screen.queryByText("古い移動の失敗")).toBeNull();
});

it("検索結果の Java に移動するボタンを表示する", async () => {
  const invoke = vi.fn(async (operation: string) =>
    operation === "fxmlReferences"
      ? {
          ...references,
          actions: [
            {
              kind: "found",
              element: "Button",
              id: "saveButton",
              name: "save",
              location: { ...location, line: 8 },
            },
            { kind: "unresolved", element: "Button", id: null, name: "check" },
            { kind: "missing", element: "Button", id: null, name: "absent" },
          ],
        }
      : undefined,
  );
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  const openLocation = vi.fn().mockResolvedValue(true);
  renderFxml(openLocation);
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: title }));
  const panel = screen.getByRole("region", { name: title });
  fireEvent.click(
    await within(panel).findByRole("button", {
      name: /saveButton.*#save.*8 行/,
    }),
  );
  expect(openLocation).toHaveBeenCalledWith(
    { ...location, line: 8 },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(
    within(panel).getByText("コントローラーに対応するメソッドがありません。"),
  ).toBeTruthy();
  expect(
    within(panel).getByText(
      "メソッドの引数、公開範囲、または継承先を確認してください。",
    ),
  ).toBeTruthy();
});

it("検索を確定できない各条件に理由を表示する", async () => {
  const results = [
    [{ kind: "noController" }, /ルート要素に fx:controller/],
    [{ kind: "syntax" }, /FXML の構文、名前空間/],
    [{ kind: "tooLarge" }, /512 KiB を超える FXML/],
    [{ kind: "tooManyActions" }, /参照が 512 件を超え/],
    [{ kind: "projectTooLarge" }, /1,024 ファイルか 16 MiB/],
    [{ kind: "incomplete" }, /Java ソースをすべて確認できません/],
    [
      { kind: "ambiguous", controller: "example.OrderController" },
      /宣言が複数/,
    ],
    [
      { kind: "missing", controller: "example.OrderController" },
      /作業ツリーで見つかりません/,
    ],
    [{ kind: "busy" }, /検索が混み合っています/],
    [{ kind: "cancelled" }, /検索を取り消しました/],
  ] as const;
  const inspect = vi.fn();
  for (const [result] of results) inspect.mockResolvedValueOnce(result);
  inspect.mockRejectedValueOnce(Error("JDK unavailable"));
  vi.stubGlobal("grove", {
    invoke: async (operation: string) => {
      if (operation === "fxmlReferences") return inspect();
    },
    on: () => () => {},
  });
  const openLocation = vi.fn().mockResolvedValue(false);
  renderFxml(openLocation);
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: title }));
  const panel = within(screen.getByRole("region", { name: title }));
  for (const [, reason] of results) {
    expect(await panel.findByText(reason)).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "再検索" }));
  }
  expect(await panel.findByText(/JDK 17 以降の java/)).toBeTruthy();
  expect(openLocation).not.toHaveBeenCalled();
});

it("編集中のモデルが入れ替わると、前の FXML の検索を取り消して遅い失敗を捨てる", async () => {
  const finish = deferred<void>();
  const search = vi.fn(async (..._args: unknown[]) => {
    await finish.promise;
    throw Error("JDK の応答が途切れました。");
  });
  const cancel = vi.fn();
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "fxmlReferences") return search(...args);
      if (operation === "cancelFxmlReferences") cancel(...args);
    },
    on: () => () => {},
  });
  const openLocation = vi.fn().mockResolvedValue(false);
  renderFxml(openLocation);
  await screen.findByText("保存済み");
  const opener = screen.getByRole("button", { name: title });
  fireEvent.click(opener);

  const pane = editor.getEditors()[0];
  const previous = pane.getModel();
  const replacement = editor.createModel("<Other/>", "xml");
  try {
    act(() => pane.setModel(replacement));
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(cancel).toHaveBeenCalledExactlyOnceWith(
      session,
      search.mock.calls[0][2],
    );
    await act(async () => finish.resolve());
    expect(pane.getValue()).toBe("<Other/>");
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    expect(openLocation).not.toHaveBeenCalled();
  } finally {
    finish.resolve();
    act(() => pane.setModel(previous));
    replacement.dispose();
  }
});

it("大きすぎる FXML は編集内容を残し、Java の検索を依頼しない", async () => {
  const largeDocument = source.replace(
    "/>",
    `>\n<!-- ${"x".repeat(512 * 1024)} -->\n</Pane>`,
  );
  const invoke = vi.fn(async (_operation: string) => undefined);
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  const openLocation = vi.fn().mockResolvedValue(false);
  renderFxml(openLocation, largeDocument);
  await screen.findByText("保存済み");
  const opener = screen.getByRole("button", { name: title });
  fireEvent.click(opener);
  const panel = within(screen.getByRole("region", { name: title }));
  expect(
    panel.getByText("512 KiB を超える FXML は解析できません。"),
  ).toBeTruthy();
  expect(invoke.mock.calls.map(([operation]) => operation)).not.toContain(
    "fxmlReferences",
  );
  fireEvent.click(opener);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(editor.getEditors()[0]?.getValue()).toBe(largeDocument);
  expect(openLocation).not.toHaveBeenCalled();
});
