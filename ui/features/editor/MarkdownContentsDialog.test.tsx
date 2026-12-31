// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import MarkdownContentsDialog from "./MarkdownContentsDialog.tsx";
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
function open(text = "# Guide\n\n## Setup", line = 1) {
  const model = editor.createModel(text, "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  const close = vi.fn();
  render(
    <MarkdownContentsDialog
      title="Markdown の目次"
      available
      close={close}
      editing={{ current: pane }}
      source={{
        model,
        version: model.getVersionId(),
        session: "test",
        path: "guide.md",
        line,
        text,
      }}
    />,
  );
  return { model, pane, close };
}
const insert = () => screen.getByRole("button", { name: "挿入" });
it("先頭の見出し位置に目次と除外コメントを一緒に挿入し、元の改行のまま一度で戻せる", async () => {
  const text = "# Guide\r\n\r\n## Setup";
  const { model, close } = open(text);
  fireEvent.click(screen.getByRole("checkbox", { name: /Guide/ }));
  fireEvent.click(insert());
  expect(close).toHaveBeenCalledOnce();
  expect(model.getValue()).toBe(
    "<!-- TOC -->\r\n\r\n- [Setup](#setup)\r\n\r\n<!-- TOC -->\r\n\r\n<!-- omit from toc -->\r\n" +
      text,
  );
  await model.undo();
  expect(model.getValue()).toBe(text);
});
it.each(["本文変更", "同じ本文の別モデル", "変更後の復帰"])(
  "%s の後に以前のプレビューを反映しない",
  (kind) => {
    const { model, pane, close } = open();
    const text = model.getValue();
    if (kind === "同じ本文の別モデル")
      pane.setModel(editor.createModel(text, "markdown"));
    else {
      model.setValue("# 変更");
      if (kind === "変更後の復帰") model.setValue(text);
    }
    const current = pane.getValue();
    fireEvent.click(insert());
    expect(screen.getByRole("alert").textContent).toContain("開き直");
    expect(pane.getValue()).toBe(current);
    expect(close).not.toHaveBeenCalled();
  },
);
it.each([
  ["本文のみ", 1, "リンク先"],
  ["# Title\n<!-- TOC -->", 1, "範囲"],
  ["# Title\n```\ncode\n```", 3, "カーソル"],
  ["# Heading\n".repeat(1001), 1, "1,000"],
] as const)(
  "生成できない場合は理由を伝えて挿入を防ぐ（%#）",
  (text, line, reason) => {
    open(text, line);
    expect(screen.getByRole("alert").textContent).toContain(reason);
    expect(screen.queryByRole("button", { name: "挿入" })).toBeNull();
  },
);
it("記号だけの見出しは選べず、有効な見出しをすべて外すと挿入できない", () => {
  open("# !!!\n## Setup");
  expect(
    screen.getByRole("checkbox", { name: /!!!/ }).hasAttribute("disabled"),
  ).toBe(true);
  const setup = screen.getByRole("checkbox", { name: /Setup/ });
  fireEvent.click(setup);
  expect(insert().hasAttribute("disabled")).toBe(true);
  fireEvent.click(setup);
  expect(insert().hasAttribute("disabled")).toBe(false);
});
it("除外コメントでコードに変わる Setext 見出しの除外を防ぐ", () => {
  open("# Title\n[ref]: guide.md\n    本文\n---");
  expect(
    screen.getByRole("checkbox", { name: /本文/ }).hasAttribute("disabled"),
  ).toBe(true);
});

it("本文と目次の合計が上限を超えると下書きを保持し、対象を絞ってやり直せる", () => {
  const text = "# Title\n## " + "a".repeat(300) + "\n\n" + "x".repeat(523600);
  const { model, close } = open(text);
  fireEvent.click(insert());
  expect(screen.getByRole("alert").textContent).toContain("524,288");
  expect(model.getValue()).toBe(text);
  fireEvent.click(screen.getByRole("checkbox", { name: /aaaa/ }));
  fireEvent.click(insert());
  expect(close).toHaveBeenCalledOnce();
  expect(model.getValue()).toContain("<!-- omit from toc -->");
});
it("入力自体が上限を超えたときも上限を案内する", () => {
  open("# Title\n" + "a".repeat(524288));
  expect(screen.getByRole("alert").textContent).toContain("524,288");
});
it("エディターが変更を拒んだときは成功扱いにしない", () => {
  const { model, close, pane } = open();
  vi.spyOn(pane, "executeEdits").mockReturnValue(false);
  fireEvent.click(insert());
  expect(screen.getByRole("alert").textContent).toContain("反映できません");
  expect(close).not.toHaveBeenCalled();
  expect(model.getValue()).toBe("# Guide\n\n## Setup");
});
it("更新前に置換範囲の内容が読め、更新しても前後の本文を保つ", () => {
  const { model } = open(
    "前文\n\n<!-- TOC -->\n- [Old](#old)\n<!-- TOC -->\n\n# New\n\n後文",
  );
  fireEvent.click(screen.getByText("現在の目次"));
  expect(screen.getByText(/\[Old\]/).textContent).toContain("#old");
  fireEvent.click(screen.getByRole("button", { name: "更新" }));
  expect(model.getValue()).toBe(
    "前文\n\n<!-- TOC -->\n\n- [New](#new)\n\n<!-- TOC -->\n\n# New\n\n後文",
  );
});
