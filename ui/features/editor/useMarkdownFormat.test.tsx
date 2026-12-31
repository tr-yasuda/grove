// @vitest-environment jsdom
import { useRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { useMarkdownFormat } from "./useMarkdownFormat.tsx";
import type { FormatReply, FormatRequest } from "./markdownInline.worker.ts";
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
const port = vi.hoisted(() => ({
  terminate: vi.fn(),
  send: vi.fn(),
  start: vi.fn(),
  receive: undefined as ((event: { data: FormatReply }) => void) | undefined,
}));
vi.mock("./markdownInline.worker.ts?worker", () => ({
  default: class {
    constructor() {
      port.start();
    }
    terminate = port.terminate;
    postMessage = port.send;
    set onmessage(handler: typeof port.receive) {
      port.receive = handler;
    }
  },
}));
afterEach(() => {
  vi.clearAllMocks();
});
function Controls({
  pane,
  path,
}: {
  pane: editor.IStandaloneCodeEditor;
  path: string;
}) {
  const editing = useRef(pane);
  const { action, linkAction, panel } = useMarkdownFormat(
    "session",
    path,
    true,
    editing,
  );
  return (
    <>
      {action}
      {linkAction}
      {panel}
    </>
  );
}
const bold = () => screen.getByRole("button", { name: "太字" });
function open(selection = new Selection(2, 3, 2, 1)) {
  const model = editor.createModel("A\r\n本文", "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  pane.setSelection(selection);
  const view = render(<Controls pane={pane} path="draft.md" />);
  fireEvent.click(screen.getByRole("button", { name: "Markdown の書式" }));
  return { model, pane, view };
}
function reply(
  data: FormatReply = {
    edit: { from: 3, to: 5, text: "**本文**", start: 5, end: 7 },
  },
) {
  act(() => port.receive?.({ data }));
}
it("改行の後ろの逆向き選択を行末で囲み、書式の内側を同じ向きで選ぶ", async () => {
  const { model, pane } = open();
  fireEvent.click(bold());
  expect(port.send).toHaveBeenCalledExactlyOnceWith({
    source: "A\r\n本文",
    start: 3,
    end: 5,
    format: "bold",
  } satisfies FormatRequest);
  reply();
  expect(model.getValue()).toBe("A\r\n**本文**");
  expect(pane.getSelection()).toEqual(new Selection(2, 5, 2, 3));
  expect(pane.getPosition()?.column).toBe(3);
  expect(screen.queryByRole("dialog")).toBeNull();
  await model.undo();
  expect(model.getValue()).toBe("A\r\n本文");
});
it("左から選んだ場合は解除後も選択の末尾にカーソルがある", () => {
  const { pane } = open(new Selection(2, 1, 2, 3));
  fireEvent.click(bold());
  reply();
  expect(pane.getPosition()?.column).toBe(5);
  fireEvent.click(screen.getByRole("button", { name: "Markdown の書式" }));
  fireEvent.click(bold());
  reply({ edit: { from: 3, to: 9, text: "本文", start: 3, end: 5 } });
  expect(pane.getSelection()).toEqual(new Selection(2, 1, 2, 3));
});
it.each(["別モデル", "選択", "版", "読み取り専用"])(
  "解析中に%sに変わると適用しない",
  (kind) => {
    const { model, pane } = open();
    fireEvent.click(bold());
    if (kind === "別モデル") {
      pane.setModel(editor.createModel(model.getValue(), "markdown"));
      pane.setSelection(new Selection(2, 3, 2, 1));
    } else if (kind === "選択") pane.setSelection(new Selection(2, 1, 2, 2));
    else if (kind === "版") {
      model.setValue("別");
      model.setValue("A\r\n本文");
      pane.setSelection(new Selection(2, 3, 2, 1));
    } else pane.updateOptions({ readOnly: true });
    const undoStop = vi.spyOn(pane, "pushUndoStop");
    reply();
    expect(undoStop).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("変更できません");
    expect(pane.getValue()).toBe("A\r\n本文");
  },
);
it.each(["閉じる", "文書移動"])(
  "解析中の%sでワーカーを停止し、遅い応答を適用しない",
  (action) => {
    const { view, pane, model } = open();
    fireEvent.click(bold());
    if (action === "閉じる")
      fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    else view.rerender(<Controls pane={pane} path="other.md" />);
    expect(port.terminate).toHaveBeenCalledOnce();
    reply();
    expect(model.getValue()).toBe("A\r\n本文");
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);
it.each(["起動", "送信", "時間切れ"])(
  "%sの失敗後に原稿を保ち、同じ選択でやり直せる",
  (kind) => {
    vi.useFakeTimers();
    const { model } = open();
    const fail = () => {
      throw Error("worker unavailable");
    };
    if (kind === "起動") port.start.mockImplementationOnce(fail);
    if (kind === "送信") port.send.mockImplementationOnce(fail);
    fireEvent.click(bold());
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByRole("alert").textContent).toContain("変更できません");
    expect(model.getValue()).toBe("A\r\n本文");
    fireEvent.click(bold());
    reply();
    expect(model.getValue()).toBe("A\r\n**本文**");
  },
);
it.each([
  ["structure", "括弧"],
  ["selection", "選択"],
  ["limit", "大きさ"],
])("%s は変更を拒否した理由を示す", (issue, reason) => {
  const { model } = open();
  fireEvent.click(bold());
  reply({ issue });
  expect(screen.getByRole("alert").textContent).toContain(reason);
  expect(model.getValue()).toBe("A\r\n本文");
});
it.each([
  ["別の行", { from: 1 }],
  ["行末の外", { to: 6 }],
  ["逆向きの置換", { to: 2 }],
  ["置換開始前の選択", { start: 2 }],
  ["置換終了後の選択", { end: 10 }],
  ["空の選択", { end: 5 }],
  ["小数の位置", { start: 5.5 }],
  ["改行を含む置換", { text: "**本\n文**" }],
] as const)("%sを含む解析結果を適用しない", (_, invalid) => {
  const { model } = open();
  fireEvent.click(bold());
  reply({
    edit: { from: 3, to: 5, text: "**本文**", start: 5, end: 7, ...invalid },
  });
  expect(screen.getByRole("alert").textContent).toContain("変更できません");
  expect(model.getValue()).toBe("A\r\n本文");
});
it("操作パネルで選択が変わったら解析を開始しない", () => {
  const { pane } = open();
  pane.setPosition({ lineNumber: 1, column: 1 });
  fireEvent.click(bold());
  expect(port.start).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("変更できません");
});
it("エディターが変更を拒否しても本文を保って再選択を促す", () => {
  const { pane, model } = open();
  vi.spyOn(pane, "executeEdits").mockReturnValue(false);
  fireEvent.click(bold());
  reply();
  expect(screen.getByRole("alert").textContent).toContain("変更できません");
  expect(model.getValue()).toBe("A\r\n本文");
});
it.each(["空", "複数行", "複数カーソル", "長すぎる原稿"])(
  "%s は書式を選ぶ前に理由を示す",
  (kind) => {
    const { pane, model } = open();
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    if (kind === "空") pane.setPosition({ lineNumber: 1, column: 1 });
    else if (kind === "複数行") pane.setSelection(new Selection(1, 1, 2, 2));
    else if (kind === "複数カーソル")
      pane.setSelections([
        new Selection(1, 1, 1, 2),
        new Selection(2, 1, 2, 3),
      ]);
    else vi.spyOn(model, "getValueLength").mockReturnValue(524289);
    fireEvent.click(screen.getByRole("button", { name: "Markdown の書式" }));
    expect(screen.getByRole("alert").textContent).toContain(
      kind === "長すぎる原稿" ? "大きさ" : "選択",
    );
    expect(screen.queryByRole("button", { name: "太字" })).toBeNull();
    expect(port.start).not.toHaveBeenCalled();
  },
);
it("ダイアログを閉じてからすぐに元のエディターへフォーカスを戻す", () => {
  const { pane } = open();
  const focus = vi.spyOn(pane, "focus").mockImplementation(() => {
    expect(document.querySelector("dialog[open]")).toBeNull();
  });
  fireEvent.click(bold());
  reply();
  expect(focus).toHaveBeenCalled();
});
it("日本語の変換中はパネルにフォーカスを移さない", () => {
  const { pane } = open();
  fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  pane.getDomNode()?.setAttribute("data-editor-composing", "true");
  fireEvent.click(screen.getByRole("button", { name: "Markdown の書式" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("選択をラベルにしてリンク先へフォーカスし、反映後はリンクの直後へ戻る", () => {
  const { model, pane } = open();
  fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Markdown リンクを挿入" }),
  );
  const destination = screen.getByRole("textbox", { name: "リンク先" });
  expect(
    screen.getByRole("textbox", { name: "表示テキスト（選択した Markdown）" }),
  ).toHaveProperty("value", "本文");
  fireEvent.change(destination, { target: { value: "a.md" } });
  fireEvent.click(screen.getByRole("button", { name: "挿入" }));
  expect(port.send).toHaveBeenCalledWith({
    source: "A\r\n本文",
    start: 3,
    end: 5,
    format: "link",
    label: "本文",
    destination: "a.md",
    title: "",
  });
  reply({ edit: { from: 3, to: 5, text: "[本文](a.md)", start: 13, end: 13 } });
  expect(model.getValue()).toBe("A\r\n[本文](a.md)");
  expect(pane.getPosition()?.column).toBe(11);
});

it.each([
  ["destination", "相対パス"],
  ["title", "タイトル"],
  ["label", "表示テキスト"],
  ["heading", "見出し"],
  ["structure", "構造"],
  ["limit", "大きさ"],
])(
  "カーソル位置への挿入で %s を拒否しても入力欄を保持する",
  (issue, message) => {
    const { pane } = open(new Selection(2, 3, 2, 3));
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Markdown リンクを挿入" }),
    );
    const box = (name: string) => screen.getByRole("textbox", { name });
    fireEvent.change(box("表示テキスト（Markdown）"), {
      target: { value: "資料" },
    });
    fireEvent.change(box("リンク先"), { target: { value: "a.md" } });
    fireEvent.change(box("タイトル（任意）"), { target: { value: "読む" } });
    fireEvent.compositionStart(box("リンク先"));
    expect(fireEvent.keyDown(box("リンク先"), { key: "Escape" })).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "挿入" }));
    expect(port.start).not.toHaveBeenCalled();
    fireEvent.compositionEnd(box("リンク先"));
    fireEvent.click(screen.getByRole("button", { name: "挿入" }));
    expect(port.send).toHaveBeenCalledWith({
      source: "A\r\n本文",
      start: 5,
      end: 5,
      format: "link",
      label: "資料",
      destination: "a.md",
      title: "読む",
    });
    reply({ issue });
    expect(screen.getByRole("alert").textContent).toContain(message);
    expect(box("タイトル（任意）")).toHaveProperty("value", "読む");
    expect(box("リンク先")).toHaveProperty("value", "a.md");
    expect(pane.getValue()).toBe("A\r\n本文");
  },
);

it("選択メニューから書式とリンクを開き、貼り付けた複数行を別のURLに連結しない", async () => {
  const { pane } = open();
  const cancel = () =>
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  cancel();
  await act(async () => {
    await pane.getAction("grove.markdown.format")?.run();
  });
  expect(screen.getByRole("dialog", { name: "Markdown の書式" })).toBeTruthy();
  cancel();
  await act(async () => {
    await pane.getAction("grove.markdown.insertLink")?.run();
  });
  const destination = screen.getByRole("textbox", { name: "リンク先" });
  const paste = (value: string) =>
    fireEvent.paste(destination, { clipboardData: { getData: () => value } });
  expect(paste("https://example.test\n別の文字")).toBe(false);
  expect(screen.getByRole("alert").textContent).toContain("複数行");
  expect(paste("https://example.test")).toBe(true);
  expect(port.send).not.toHaveBeenCalled();
});

it("空白だけを選択したときは入力を求めず、選択解除を案内する", () => {
  const { pane, model } = open();
  fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  model.setValue("前  後");
  pane.setSelection(new Selection(1, 2, 1, 4));
  fireEvent.click(
    screen.getByRole("button", { name: "Markdown リンクを挿入" }),
  );
  expect(screen.getByRole("alert").textContent).toContain("選択を解除");
  expect(screen.queryByRole("textbox", { name: /リンク先/ })).toBeNull();
});
