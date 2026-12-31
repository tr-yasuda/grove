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
import { useMarkdownSnippet } from "./useMarkdownSnippet.tsx";
import type { SnippetReply } from "./markdownSnippet.worker.ts";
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
  receive: undefined as ((event: { data: SnippetReply }) => void) | undefined,
}));
vi.mock("./markdownSnippet.worker.ts?worker", () => ({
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
  const { action, panel } = useMarkdownSnippet("session", path, true, editing);
  return (
    <>
      {action}
      {panel}
    </>
  );
}
const source = "例\r\n~~~js\r\nuse\r\n~~~";
const result = {
  language: "js",
  start: 10,
  end: 13,
  suggestions: [{ label: "user", text: "user", from: 0, to: 3 }],
  diagnostics: [{ message: "Expected", from: 3, to: 3 }],
} as const;
function open(selection = new Selection(3, 4, 3, 4), text = source) {
  const model = editor.createModel(text, "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  pane.setSelection(selection);
  const view = render(<Controls pane={pane} path="draft.md" />);
  fireEvent.click(screen.getByRole("button", { name: "Markdown のコード例" }));
  return { model, pane, view };
}
function reply(
  data: SnippetReply = {
    ...result,
    suggestions: [...result.suggestions],
    diagnostics: [...result.diagnostics],
  },
) {
  act(() => port.receive?.({ data }));
}
const complete = () =>
  fireEvent.click(screen.getByRole("button", { name: "user" }));
it("原稿の本文だけを置換して一度の Undo で元の改行ごと復元する", async () => {
  const { model, pane } = open();
  expect(port.send).toHaveBeenCalledExactlyOnceWith({ source, offset: 13 });
  reply();
  complete();
  expect(model.getValue()).toBe("例\r\n~~~js\r\nuser\r\n~~~");
  expect(pane.getPosition()).toMatchObject({ lineNumber: 3, column: 5 });
  expect(screen.queryByRole("dialog")).toBeNull();
  await model.undo();
  expect(model.getValue()).toBe(source);
});
it("本文末尾の診断を選んでも閉じ記号を選択しない", () => {
  const { model, pane } = open(new Selection(3, 1, 3, 1));
  reply();
  fireEvent.click(screen.getByRole("button", { name: /3:4 Expected/ }));
  expect(pane.getSelection()).toEqual(new Selection(3, 4, 3, 4));
  expect(model.getValue()).toBe(source);
});
it.each(["原稿", "位置", "読取専用", "モデル"])(
  "%s が変われば古い候補を使わない",
  (change) => {
    const { model, pane } = open();
    reply();
    if (change === "原稿") {
      model.setValue("別の原稿");
      model.setValue(source);
      pane.setPosition({ lineNumber: 3, column: 4 });
    }
    if (change === "位置") pane.setPosition({ lineNumber: 3, column: 2 });
    if (change === "読取専用") pane.updateOptions({ readOnly: true });
    if (change === "モデル") {
      pane.setModel(editor.createModel(source, "markdown"));
      pane.setPosition({ lineNumber: 3, column: 4 });
    }
    complete();
    expect(screen.getByRole("alert").textContent).toContain("もう一度");
    expect(model.getValue()).toBe(source);
    expect(pane.getValue()).toBe(source);
  },
);
it("ファイル切替で解析を中断し操作を外す", () => {
  const { pane, view } = open();
  view.rerender(<Controls pane={pane} path="next.js" />);
  expect(port.terminate).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});
it("選択中は範囲を上書きしない", () => {
  open(new Selection(3, 1, 3, 4));
  expect(port.start).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("カーソル");
});
it("大きすぎる原稿を転送しない", () => {
  open(undefined, source + "a".repeat(512 * 1024));
  expect(port.start).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("大きすぎ");
});
it("応答がないときは解析を止めて原稿に戻れる", () => {
  vi.useFakeTimers();
  const { model } = open();
  act(() => vi.advanceTimersByTime(5000));
  expect(port.terminate).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toContain("再試行");
  fireEvent.click(screen.getByRole("button", { name: "原稿に戻る" }));
  expect(model.getValue()).toBe(source);
});
it("転送失敗時は再試行の案内を表示する", () => {
  port.send.mockImplementationOnce(() => {
    throw new Error("failed");
  });
  open();
  expect(port.terminate).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toContain("再試行");
});
it.each(["outside", "failed"] as const)(
  "対象外と解析失敗を区別する %s",
  (issue) => {
    open();
    reply({ issue });
    expect(screen.getByRole("alert").textContent).toContain(
      issue === "outside" ? "カーソル" : "再試行",
    );
  },
);
it("解析対象に候補も構文エラーもない場合を示す", () => {
  open();
  reply({ ...result, language: "ts", suggestions: [], diagnostics: [] });
  expect(screen.getByText("候補はありません。")).toBeTruthy();
  expect(screen.getByText("構文エラーは報告されていません。")).toBeTruthy();
});
it.each([
  [-1, 3, "user"],
  [0, 4, "user"],
  [0, 2, "user"],
  [0, 3, "a\nb"],
] as const)("不正な候補 %i–%i %s から原稿を守る", (from, to, text) => {
  const { model } = open();
  reply({
    ...result,
    suggestions: [{ label: "user", from, to, text }],
    diagnostics: [],
  });
  complete();
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(model.getValue()).toBe(source);
});
it("解析中に文書が閉じられても診断位置を読まない", () => {
  const { model } = open();
  model.dispose();
  reply();
  expect(screen.getByRole("alert").textContent).toContain("もう一度");
});
it("編集できない場合は候補を反映したように見せない", () => {
  const { pane, model } = open();
  vi.spyOn(pane, "executeEdits").mockReturnValue(false);
  reply();
  expect(document.activeElement?.textContent).toBe("user");
  complete();
  expect(screen.getByRole("alert").textContent).toContain("再試行");
  expect(model.getValue()).toBe(source);
});
