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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { PastedComparison } from "./PastedComparison.tsx";

beforeEach(() => {
  stubMonacoEnvironment();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const pane of editor.getEditors()) pane.dispose();
  for (const model of editor.getModels()) model.dispose();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

function openComparison(
  selection?: string,
  multiple = false,
  stale = false,
  text = "先頭\n  編集中  \n末尾\n",
  bom = true,
) {
  const pane = editor.create(document.createElement("div"), { value: text });
  const model = pane.getModel()!;
  if (!bom) model.setValue("a" + text);
  if (!bom)
    model.applyEdits([
      {
        range: {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 2,
        },
        text: "",
      },
    ]);
  const close = vi.fn();
  render(
    <PastedComparison
      path="working.txt"
      source={{
        text,
        pane,
        model,
        version: model.getVersionId() - (stale ? 1 : 0),
        selection,
        multiple,
      }}
      close={close}
    />,
  );
  return { model, text, close };
}

it("貼り付けた本文と未保存の選択範囲を比較し、元の本文を保ったまま入力へ戻る", () => {
  const { model, text } = openComparison("  編集中  ");
  const input = screen.getByRole("textbox", { name: "貼り付けるテキスト" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "  比較先  \r\n" } });
  fireEvent.click(screen.getByRole("button", { name: "比較" }));
  const diff = editor.getDiffEditors()[0].getModel();
  expect(diff?.original.getValue()).toBe("  比較先  \n");
  expect(diff?.modified.getValue()).toBe("  編集中  ");
  expect(model.getValue()).toBe(text);
  fireEvent.click(screen.getByRole("button", { name: "入力に戻る" }));
  const returned = screen.getByRole("textbox", { name: "貼り付けるテキスト" });
  expect(returned).toHaveProperty("value", "  比較先  \n");
  expect(document.activeElement).toBe(returned);
});

it("全文を選び、差分の左右を入れ替える", () => {
  openComparison("  編集中  ");
  const selected = screen.getByRole("radio", { name: "選択範囲" });
  expect(selected).toHaveProperty("checked", true);
  fireEvent.click(screen.getByRole("radio", { name: "エディターの全文" }));
  const input = screen.getByRole("textbox", { name: "貼り付けるテキスト" });
  fireEvent.change(input, { target: { value: "\n  " } });
  fireEvent.click(screen.getByRole("button", { name: "比較" }));
  fireEvent.click(screen.getByRole("button", { name: "左右を入れ替え" }));
  const diff = editor.getDiffEditors()[0].getModel();
  expect(diff?.original.getValue()).toBe("先頭\n  編集中  \n末尾\n");
  expect(diff?.modified.getValue()).toBe("\n  ");
  fireEvent.click(screen.getByRole("button", { name: "入力に戻る" }));
  fireEvent.click(screen.getByRole("radio", { name: "選択範囲" }));
  fireEvent.click(screen.getByRole("button", { name: "比較" }));
  expect(editor.getDiffEditors()[0].getModel()?.original.getValue()).toBe(
    "  編集中  ",
  );
});

it("複数の選択範囲がある場合は案内を出して全文を比較する", () => {
  const { text } = openComparison("編集", true);
  expect(screen.queryByRole("radio", { name: "選択範囲" })).toBeNull();
  expect(
    screen.getByText("カーソルが複数あるため、エディターの全文を比較します。"),
  ).toBeTruthy();
  const input = screen.getByRole("textbox", { name: "貼り付けるテキスト" });
  fireEvent.change(input, { target: { value: "比較先" } });
  fireEvent.click(screen.getByRole("button", { name: "比較" }));
  expect(editor.getDiffEditors()[0].getModel()?.modified.getValue()).toBe(text);
});

it("8 MiB を超える貼り付けは比較に使わず、現在の入力からやり直せる", () => {
  openComparison();
  const dialog = screen.getByRole("dialog", {
    name: "貼り付けたテキストと比較",
  });
  const input = within(dialog).getByRole("textbox", {
    name: "貼り付けるテキスト",
  });
  const compare = within(dialog).getByRole("button", {
    name: "比較",
  });
  expect(compare).toHaveProperty("disabled", true);
  fireEvent.change(input, { target: { value: "残す文字" } });
  const oversized = "é".repeat(4 * 1024 * 1024 + 1);
  expect(
    fireEvent.paste(input, { clipboardData: { getData: () => oversized } }),
  ).toBe(false);
  expect(within(dialog).getByRole("alert").textContent).toContain("8 MiB");
  expect(input).toHaveProperty("value", "残す文字");
  expect(compare).toHaveProperty("disabled", true);
  fireEvent.change(input, { target: { value: "短い比較先" } });
  expect(within(dialog).queryByRole("alert")).toBeNull();
  expect(compare).toHaveProperty("disabled", false);
});

it("比較中に元の本文が変わると古い差分を破棄し、案内を表示する", () => {
  const { model, close } = openComparison();
  const dialog = screen.getByRole("dialog", {
    name: "貼り付けたテキストと比較",
  });
  const input = within(dialog).getByRole("textbox", {
    name: "貼り付けるテキスト",
  });
  fireEvent.change(input, { target: { value: "比較先" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "比較" }));
  expect(editor.getDiffEditors()).toHaveLength(1);
  act(() => model.setValue("更新された本文\n"));
  expect(editor.getDiffEditors()).toHaveLength(0);
  const notice = within(dialog).getByRole("alert");
  expect(notice.textContent).toContain("エディターの本文が変わりました");
  expect(document.activeElement).toBe(notice);
  fireEvent.click(within(dialog).getByRole("button", { name: "比較を閉じる" }));
  expect(close).toHaveBeenCalledOnce();
});

it("開くまでに原稿の版が変わったら比較用の入力を受け付けない", () => {
  openComparison(undefined, false, true);
  expect(
    within(screen.getByRole("dialog")).getByRole("alert").textContent,
  ).toContain("エディターの本文が変わりました");
  expect(
    screen.queryByRole("textbox", { name: "貼り付けるテキスト" }),
  ).toBeNull();
});

it("選択部分を置換した後の入力全体が8 MiBを超える貼り付けだけを止める", () => {
  openComparison();
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "貼り付けるテキスト",
  });
  fireEvent.change(input, { target: { value: "ab" } });
  const clipboardData = { getData: () => "é".repeat(4 * 1024 * 1024) };
  input.setSelectionRange(0, 1);
  expect(fireEvent.paste(input, { clipboardData })).toBe(false);
  expect(input.value).toBe("ab");
  input.setSelectionRange(0, 2);
  expect(fireEvent.paste(input, { clipboardData })).toBe(true);
  expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
});

it("変換中の Esc で比較欄を閉じず、変換後の Esc は通常の操作に戻る", () => {
  openComparison();
  const input = screen.getByRole("textbox", { name: "貼り付けるテキスト" });
  fireEvent.change(input, { target: { value: "貼り付け済み" } });
  expect(fireEvent.keyDown(input, { key: "Escape", isComposing: true })).toBe(
    false,
  );
  expect(input).toHaveProperty("value", "貼り付け済み");
  expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(true);
});

it("差分計算が途中で終了した場合に部分的な結果を確定した差分として見せない", async () => {
  const create = editor.createDiffEditor;
  vi.spyOn(editor, "createDiffEditor").mockImplementation((...args) => {
    const diff = create(...args);
    Object.defineProperty(diff, "getDiffComputationResult", {
      value: () => ({ quitEarly: true }),
    });
    return diff;
  });
  openComparison();
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(
    dialog.getByRole("textbox", { name: "貼り付けるテキスト" }),
    { target: { value: "比較先" } },
  );
  fireEvent.click(dialog.getByRole("button", { name: "比較" }));
  expect(await dialog.findByRole("alert")).toHaveProperty(
    "textContent",
    expect.stringContaining("差分を最後まで計算できませんでした"),
  );
  expect(editor.getDiffEditors()).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: "入力に戻る" }));
  expect(
    dialog.getByRole("textbox", { name: "貼り付けるテキスト" }),
  ).toHaveProperty("value", "比較先");
});

it("選択と貼り付けの先頭にある本文の U+FEFF を左右どちらでも保持する", () => {
  openComparison("\uFEFFbeta");
  fireEvent.change(
    screen.getByRole("textbox", { name: "貼り付けるテキスト" }),
    { target: { value: "\uFEFFalpha" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "比較" }));
  const models = () => editor.getDiffEditors()[0].getModel()!;
  expect(models().modified.getValue()).toBe("\uFEFFbeta");
  expect(models().original.getValue()).toBe("\uFEFFalpha");
  expect(screen.getAllByText(/BOM なし/)).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "左右を入れ替え" }));
  expect(models().original.getValue()).toBe("\uFEFFbeta");
  expect(models().modified.getValue()).toBe("\uFEFFalpha");
});

it.each([true, false])(
  "全文の先頭の U+FEFF を元のモデルの BOM 有無に応じて比較する（BOM %s）",
  (bom) => {
    openComparison(undefined, false, false, "\uFEFFbeta", bom);
    fireEvent.change(
      screen.getByRole("textbox", { name: "貼り付けるテキスト" }),
      { target: { value: "beta" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "比較" }));
    expect(editor.getDiffEditors()[0].getModel()?.modified.getValue()).toBe(
      bom ? "beta" : "\uFEFFbeta",
    );
    expect(screen.getAllByText(/BOM なし/)).toHaveLength(bom ? 1 : 2);
  },
);

it("差分計算の応答がない間は計算中と示し、応答が途絶えたら入力に戻れる", () => {
  const create = editor.createDiffEditor;
  vi.spyOn(editor, "createDiffEditor").mockImplementation((...args) => {
    const diff = create(...args);
    vi.spyOn(diff, "getLineChanges").mockReturnValue(null);
    return diff;
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    openComparison();
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(
      dialog.getByRole("textbox", { name: "貼り付けるテキスト" }),
      { target: { value: "比較先" } },
    );
    fireEvent.click(dialog.getByRole("button", { name: "比較" }));
    expect(dialog.getByText("差分を計算中…")).toBeDefined();
    act(() => vi.advanceTimersByTime(10_000));
    expect(dialog.getByRole("alert").textContent).toContain(
      "最後まで計算できません",
    );
    expect(editor.getDiffEditors()).toHaveLength(0);
    fireEvent.click(dialog.getByRole("button", { name: "入力に戻る" }));
    expect(
      dialog.getByRole("textbox", { name: "貼り付けるテキスト" }),
    ).toHaveProperty("value", "比較先");
  } finally {
    vi.useRealTimers();
  }
});
