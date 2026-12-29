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
import type { KotlinPatternResult } from "../../../src/modules/kotlin/codePatternContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { KotlinCodePatternPanel } from "./KotlinCodePatternPanel.tsx";

const invoke = vi.fn<Window["grove"]["invoke"]>();
const source = "val result = pair(first, first)";
const expression = "pair($value$, $value$)";
const matches = {
  kind: "matches",
  limited: false,
  matches: [{ start: 13, end: source.length }],
} satisfies KotlinPatternResult;

beforeEach(() => {
  stubMonacoEnvironment();
  invoke.mockReset().mockResolvedValue(matches);
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
});

afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) pane.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(text: string | null = source) {
  const container = document.createElement("div");
  const pane = editor.create(
    container,
    text === null ? { model: null } : { value: text },
  );
  const close = vi.fn();
  render(
    <KotlinCodePatternPanel
      sessionId="session"
      editorRef={{ current: pane }}
      close={close}
    />,
  );
  const panel = within(screen.getByRole("region", { name: "構文検索" }));
  const field = panel.getByRole("textbox", { name: "検索式" });
  const search = screen.getByRole<HTMLButtonElement>("button", {
    name: "検索",
  });
  expect(document.activeElement).toBe(field);
  expect(search.disabled).toBe(true);
  fireEvent.change(field, { target: { value: expression } });
  return { pane, close, field, search, panel };
}

test("変換確定のキーを受け流し、検索結果を選ぶとモデルの一致範囲を選択する", async () => {
  const { pane, close, field } = open();
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, isComposing: true });
  fireEvent.keyDown(field, { key: "Escape", isComposing: true });
  expect(invoke).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  });
  expect(invoke).toHaveBeenCalledWith(
    "searchKotlinCodePattern",
    "session",
    expect.any(String),
    source,
    expression,
  );
  fireEvent.click(screen.getByRole("button", { name: /pair\(first, first\)/ }));
  const selection = pane.getSelection();
  expect(selection && pane.getModel()?.getValueInRange(selection)).toBe(
    "pair(first, first)",
  );
  fireEvent.keyDown(field, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
});

test("検索中に式を編集すると要求を中止し、古い候補を表示しない", async () => {
  const reply = deferred<KotlinPatternResult>();
  invoke.mockReturnValueOnce(reply.promise);
  const { close, field, search } = open();
  fireEvent.click(search);
  expect(screen.getByText("Kotlin の式を検索しています…")).toBeTruthy();
  expect(search.disabled).toBe(true);
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  expect(invoke).toHaveBeenCalledOnce();
  const request = invoke.mock.calls[0][2];
  fireEvent.change(field, { target: { value: "pair(x, y)" } });
  expect(invoke).toHaveBeenLastCalledWith("cancelKotlinCodePattern", request);
  await act(async () => {
    reply.resolve(matches);
  });
  expect(screen.queryByRole("list", { name: "構文検索の結果" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(close).toHaveBeenCalledOnce();
});

test("モデルを差し替えると古い候補を消し、次の検索では新しい本文を送る", async () => {
  const { pane, search, panel } = open();
  await act(async () => {
    fireEvent.click(search);
  });
  expect(
    screen.getByRole("button", { name: /pair\(first, first\)/ }),
  ).toBeTruthy();
  const newModel = editor.createModel("val different = 42");
  try {
    act(() => pane.setModel(newModel));
    expect((await panel.findByRole("alert")).textContent).toContain(
      "本文が変わりました",
    );
    expect(screen.queryByRole("list", { name: "構文検索の結果" })).toBeNull();
    invoke.mockResolvedValue({ kind: "matches", matches: [], limited: false });
    await act(async () => {
      fireEvent.click(search);
    });
    expect(invoke).toHaveBeenLastCalledWith(
      "searchKotlinCodePattern",
      "session",
      expect.any(String),
      "val different = 42",
      expression,
    );
    expect(screen.getByText("0 件")).toBeTruthy();
  } finally {
    newModel.dispose();
  }
});

test.each([
  ["inputLimit", "本文は 1 MiB"],
  ["querySyntax", "Kotlin の式を一つ"],
  ["sourceSyntax", "本文に構文エラー"],
  ["unavailable", "Kotlin/JVM の kotlinc"],
  ["temporaryDirectory", "TMPDIR"],
  ["changed", "本文が変わりました"],
  ["busy", "別の構文検索が終了"],
  ["cancelled", "構文検索を中止"],
  ["timeout", "構文検索が時間切れ"],
  ["failed", "構文検索が完了しませんでした"],
  ["invalidOutput", "構文検索が完了しませんでした"],
  ["outputLimit", "構文検索が完了しませんでした"],
] as const)("失敗 %s を表示して同じ検索式を保持する", async (kind, hint) => {
  invoke.mockResolvedValue({ kind });
  const { field, search, panel } = open();
  await act(async () => {
    fireEvent.click(search);
  });
  expect((await panel.findByRole("alert")).textContent).toContain(hint);
  expect((field as HTMLTextAreaElement).value).toBe(expression);
  expect(search.disabled).toBe(false);
});

test("モデルがない場合と上限を超えた式では JVM を起動しない", async () => {
  const { search, panel } = open(null);
  fireEvent.click(search);
  expect((await panel.findByRole("alert")).textContent).toContain(
    "本文が変わりました",
  );
  cleanup();
  const next = open();
  fireEvent.change(next.field, { target: { value: "式".repeat(3_000) } });
  fireEvent.click(next.search);
  expect((await next.panel.findByRole("alert")).textContent).toContain(
    "本文は 1 MiB",
  );
  expect(invoke).not.toHaveBeenCalled();
});

test("一覧では一部の文字を表示し、選ぶと式全体を選択する", async () => {
  const code = `match("${"a".repeat(180)}")`;
  const text = "val result = " + code;
  invoke.mockResolvedValue({
    kind: "matches",
    limited: true,
    matches: [{ start: 13, end: text.length }],
  });
  const { pane, search } = open(text);
  await act(async () => {
    fireEvent.click(search);
  });
  expect(screen.getByText(/先頭 1 件を表示/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /match\("a+…/ }));
  const selection = pane.getSelection();
  expect(selection && pane.getModel()?.getValueInRange(selection)).toBe(code);
});

test("IPC エラー後に検索し直せて、返信の時点で版が違う場合は結果を受け入れない", async () => {
  const { pane, search, panel } = open();
  invoke.mockRejectedValueOnce(Error("IPC closed"));
  await act(async () => {
    fireEvent.click(search);
  });
  expect((await panel.findByRole("alert")).textContent).toContain(
    "構文検索が完了しませんでした",
  );
  const reply = deferred<KotlinPatternResult>();
  invoke.mockReturnValueOnce(reply.promise);
  fireEvent.click(search);
  const model = pane.getModel();
  if (!model) throw Error("検索対象のモデルがありません。");
  vi.spyOn(model, "getVersionId").mockReturnValue(model.getVersionId() + 1);
  await act(async () => {
    reply.resolve(matches);
  });
  expect((await panel.findByRole("alert")).textContent).toContain(
    "本文が変わりました",
  );
  expect(panel.queryByRole("list")).toBeNull();
});

test("選ぶ直前に本文の版が変わった候補へカーソルを移さない", async () => {
  const { pane, search, panel } = open();
  await act(async () => {
    fireEvent.click(search);
  });
  const previous = pane.getSelection();
  const model = pane.getModel();
  if (!model) throw Error("検索対象のモデルがありません。");
  vi.spyOn(model, "getVersionId").mockReturnValue(model.getVersionId() + 1);
  fireEvent.click(panel.getByRole("button", { name: /pair\(first, first\)/ }));
  expect(pane.getSelection()).toEqual(previous);
  expect((await panel.findByRole("alert")).textContent).toContain(
    "本文が変わりました",
  );
});
