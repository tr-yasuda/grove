// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { trackLineBookmarks } from "./lineBookmarkTracker.ts";
import MarkdownTableDialog from "./MarkdownTableDialog.tsx";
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
  for (const pane of editor.getEditors()) pane.dispose();
  for (const model of editor.getModels()) model.dispose();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function open(text = "# 集計\n\n以上", line = 2) {
  const model = editor.createModel(text, "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  const close = vi.fn();
  const onPending = vi.fn();
  render(
    <MarkdownTableDialog
      title="Markdown の表"
      available
      close={close}
      onPending={onPending}
      editing={{ current: pane }}
      source={{
        model,
        version: model.getVersionId(),
        session: "test",
        path: "data.md",
        line,
        text,
        column: 1,
      }}
    />,
  );
  return { model, pane, close, onPending };
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const cell = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });
function fill(name: string, value: string) {
  fireEvent.change(cell(name), { target: { value } });
}
it("見出しと値を一緒に列移動し、挿入後に一度で戻せる", async () => {
  const { model, close } = open();
  fill("見出し 1", "担当");
  fill("見出し 2", "残数");
  fill("1 行 1 列", "Alex");
  fill("1 行 2 列", "2");
  fireEvent.focus(cell("1 行 1 列"));
  click("列を右へ");
  expect(cell("見出し 2").value).toBe("担当");
  expect(cell("1 行 2 列").value).toBe("Alex");
  click("挿入");
  expect(close).toHaveBeenCalledOnce();
  expect(model.getValue()).toContain("| 2 | Alex |");
  await model.undo();
  expect(model.getValue()).toBe("# 集計\n\n以上");
});
it("対象が変わったら入力を残し、貼り付け先を取り違えない", () => {
  const { model, close } = open();
  fill("見出し 1", "未確定");
  model.setValue("変更後");
  click("挿入");
  expect(screen.getByRole("alert").textContent).toContain("本文");
  expect(cell("見出し 1").value).toBe("未確定");
  expect(close).not.toHaveBeenCalled();
  expect(model.getValue()).toBe("変更後");
});
it("パイプがセル区切りになる場合は適用前に理由を示し、修正してやり直せる", () => {
  const { model } = open();
  fill("1 行 2 列", "a|b");
  click("挿入");
  expect(screen.getByRole("alert").textContent).toContain("\\|");
  fill("1 行 2 列", "a\\|b");
  click("挿入");
  expect(model.getValue()).toContain("a\\|b");
});

it("列を動かすと配置も移り、追加や削除で隣の値を失わない", () => {
  open("| A | B |\n| ---: | --- |\n| a | b |", 3);
  click("列を右へ");
  const align = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "2 列目の配置",
  });
  expect(align.value).toBe("right");
  fireEvent.change(align, { target: { value: "center" } });
  click("右に列を追加");
  expect(cell("1 行 3 列").value).toBe("");
  fill("1 行 3 列", "c");
  fireEvent.focus(cell("1 行 3 列"));
  click("列を左へ");
  click("列を削除");
  expect(cell("1 行 2 列").value).toBe("a");
  expect(align.value).toBe("center");
  click("Markdown を確認");
  expect(screen.getByText(/\| B \| A \|/).textContent).toContain(":---:");
});
it("IME 確定の Enter では行を増やさず、追加した行を移動・削除できる", () => {
  open();
  const first = cell("1 行 1 列");
  fireEvent.focus(first);
  fireEvent.keyDown(first, { key: "Enter", shiftKey: true, isComposing: true });
  expect(screen.queryByRole("textbox", { name: "3 行 1 列" })).toBeNull();
  fill("1 行 1 列", "one");
  fill("2 行 1 列", "two");
  fireEvent.keyDown(first, { key: "Enter", shiftKey: true });
  expect(cell("2 行 1 列").value).toBe("");
  expect(cell("3 行 1 列").value).toBe("two");
  fill("2 行 1 列", "new");
  click("行を上へ");
  expect(cell("1 行 1 列").value).toBe("new");
  click("行を下へ");
  click("行を削除");
  expect(cell("2 行 1 列").value).toBe("two");
});
it("入力中にキャンセルしても確認前には破棄しない", () => {
  const { close } = open();
  fill("見出し 1", "担当");
  click("キャンセル");
  expect(close).not.toHaveBeenCalled();
  click("編集を続ける");
  expect(cell("見出し 1").value).toBe("担当");
  click("キャンセル");
  click("破棄");
  expect(close).toHaveBeenCalledOnce();
});
it("複数行の貼り付けで改行を黙って消さない", () => {
  open();
  const first = cell("1 行 1 列");
  fireEvent.paste(first, { clipboardData: { getData: () => "A\r\nB" } });
  expect(first.value).toBe("A<br>B");
});
it.each([
  ["本文", 1, "空行"],
  ["|a|b|\n|-|-|\n|A|B|C|", 2, "列数"],
  ["# " + "x".repeat(524288), 1, "524,288"],
] as const)(
  "挿入・更新できない理由を示して本文は変更しない（%#）",
  (text, line, why) => {
    const { model } = open(text, line);
    expect(screen.getByRole("alert").textContent).toContain(why);
    expect(screen.queryByRole("textbox", { name: "見出し 1" })).toBeNull();
    expect(model.getValue()).toBe(text);
  },
);

it("見出しだけの表へ行を追加し、エディターが反映を拒んでも修正内容を残す", () => {
  const { model, pane, close } = open("| A |\n| --- |", 2);
  vi.spyOn(pane, "executeEdits").mockReturnValue(false);
  click("下に行を追加");
  fill("1 行 1 列", "value");
  click("更新");
  expect(screen.getByRole("alert").textContent).toContain("反映できません");
  expect(cell("1 行 1 列").value).toBe("value");
  expect(model.getValue()).toBe("| A |\n| --- |");
  expect(close).not.toHaveBeenCalled();
});
it("プレビューでもセルの不備を検査し、確認後にそのまま閉じられる", () => {
  open();
  fill("見出し 1", "a|b");
  click("Markdown を確認");
  expect(screen.getByRole("alert").textContent).toContain("\\|");
  fill("見出し 1", "AB");
  click("Markdown を確認");
  expect(screen.getByText(/\| AB \|/).textContent).toContain("---");
  click("Markdown を確認");
  expect(screen.queryByText(/\| AB \|/)).toBeNull();
});
it("本文行の上限を超える表を切り詰めない", () => {
  const text = "|A|\n|---|\n" + "|x|\n".repeat(101);
  const { model } = open(text, 3);
  expect(screen.getByRole("alert").textContent).toContain("100行");
  expect(model.getValue()).toBe(text);
});
it("列の配置を選んでから移動し、同じ列の次の行へ Enter で移る", async () => {
  open();
  const align = screen.getByRole("combobox", { name: "2 列目の配置" });
  fireEvent.focus(align);
  click("列を左へ");
  const first = cell("1 行 2 列");
  fireEvent.focus(first);
  fireEvent.keyDown(first, { key: "Enter" });
  await waitFor(() => expect(document.activeElement).toBe(cell("2 行 2 列")));
});
it("変更せずにキャンセルすれば確認なしで戻る", () => {
  const { close } = open();
  click("キャンセル");
  expect(close).toHaveBeenCalledOnce();
});
it("編集を破棄する確認中に再度 Escape を押しても入力を失わない", () => {
  const { close } = open();
  fill("見出し 1", "未確定");
  const dialog = screen.getByRole("dialog");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(close).not.toHaveBeenCalled();
  expect(cell("見出し 1").value).toBe("未確定");
});
it.each(["同じ版番号の別モデル", "同じ本文に戻した後"])(
  "%s には以前の表を反映しない",
  (kind) => {
    const text = "# Guide\n\nNext";
    const { model, pane, close } = open(text);
    fill("見出し 1", "未確定");
    if (kind === "同じ版番号の別モデル")
      pane.setModel(editor.createModel(text, "markdown"));
    else {
      model.setValue("# Other");
      model.setValue(text);
    }
    click("挿入");
    expect(screen.getByRole("alert").textContent).toContain("開き直");
    expect(pane.getValue()).toBe(text);
    expect(close).not.toHaveBeenCalled();
  },
);
it("配置とセルを更新しても間にある行のブックマークを保つ", async () => {
  const text = "| A | B |\n| --- | --- |\n| bookmarked | 1 |\n| other | 2 |";
  const { model } = open(text, 4);
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.attach("unchanged", 3);
    fill("2 行 2 列", "3");
    fireEvent.change(screen.getByRole("combobox", { name: "2 列目の配置" }), {
      target: { value: "right" },
    });
    click("更新");
    expect(model.getValue()).toContain("other | 3");
    expect(bookmarks.line("unchanged")).toBe(3);
    await model.undo();
    expect(model.getValue()).toBe(text);
    expect(bookmarks.line("unchanged")).toBe(3);
  } finally {
    bookmarks.dispose();
  }
});
it("入力中の値を再読み込みから保護し、破棄を選んだときだけ保護を解く", () => {
  const { onPending } = open();
  fill("見出し 1", "draft");
  expect(onPending).toHaveBeenLastCalledWith(true);
  click("キャンセル");
  expect(onPending).toHaveBeenLastCalledWith(true);
  click("破棄");
  expect(onPending).toHaveBeenLastCalledWith(false);
});
it("行を挿入し離れた行も編集するとき、中間の行ブックマークを移動先でも保つ", async () => {
  const text = "| A | B |\n| --- | --- |\n| bookmarked | 1 |\n| other | 2 |";
  const { model } = open(text, 1);
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.attach("unchanged", 3);
    click("下に行を追加");
    fill("3 行 2 列", "3");
    click("更新");
    expect(model.getValue()).toContain("other | 3");
    expect(bookmarks.line("unchanged")).toBe(4);
    await model.undo();
    expect(model.getValue()).toBe(text);
    expect(bookmarks.line("unchanged")).toBe(3);
  } finally {
    bookmarks.dispose();
  }
});
it("変換中フラグが解除済みの IME 確定でも行を追加しない", () => {
  open();
  fireEvent.keyDown(cell("見出し 1"), {
    key: "Enter",
    shiftKey: true,
    keyCode: 229,
    isComposing: false,
  });
  expect(screen.queryByRole("textbox", { name: "3 行 1 列" })).toBeNull();
});
it("行を入れ替えて隣の値を変え、末尾に行を足しても一度で元に戻せる", async () => {
  const text = "| A | B |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n\nNext";
  const { model } = open(text, 4);
  fireEvent.focus(cell("2 行 1 列"));
  click("行を上へ");
  fill("2 行 2 列", "3");
  fireEvent.focus(cell("2 行 2 列"));
  click("下に行を追加");
  fill("3 行 1 列", "c");
  click("更新");
  expect(model.getValue()).toBe(
    "| A | B |\n| --- | --- |\n| b | 2 |\n| a | 3 |\n| c |  |\n\nNext",
  );
  await model.undo();
  expect(model.getValue()).toBe(text);
});
it("最終行の削除と直前の値の変更をまとめても後ろの段落を保つ", async () => {
  const text =
    "| A | B |\r\n| --- | --- |\r\n| a | 1 |\r\n| b | 2 |\r\n\r\nNext";
  const { model } = open(text, 4);
  fireEvent.focus(cell("2 行 1 列"));
  click("行を削除");
  fill("1 行 2 列", "4");
  click("更新");
  expect(model.getValue()).toBe(
    "| A | B |\r\n| --- | --- |\r\n| a | 4 |\r\n\r\nNext",
  );
  await model.undo();
  expect(model.getValue()).toBe(text);
});
it.each([false, true])(
  "行を動かして元に戻すとその行のブックマークを失わない（別行の変更 %s）",
  (other) => {
    const text = "| A | B |\n| --- | --- |\n| x | y |\n| z | w |";
    const { model, close } = open(text, 3);
    const version = model.getVersionId();
    const bookmarks = trackLineBookmarks(model);
    try {
      bookmarks.attach("returned", 3);
      fireEvent.focus(cell("1 行 1 列"));
      click("行を下へ");
      click("行を上へ");
      if (other) fill("2 行 2 列", "new");
      click("更新");
      expect(close).toHaveBeenCalled();
      expect(model.getValue()).toBe(other ? text.replace("w", "new") : text);
      expect(bookmarks.line("returned")).toBe(3);
      expect(model.getVersionId() === version).toBe(!other);
    } finally {
      bookmarks.dispose();
    }
  },
);
