// @vitest-environment jsdom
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
import MarkdownListDialog from "./MarkdownListDialog.tsx";
import type { ListRequest, ListReply } from "./markdownList.worker.ts";
import { markdownListPlan } from "./markdownListPlan.ts";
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
function open(
  text = "9. A\r\n9. B\r\n   - C",
  line = 1,
  listSelection?: Selection | "multiple",
) {
  const model = editor.createModel(text, "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  if (listSelection && listSelection !== "multiple")
    pane.setSelection(listSelection);
  const close = vi.fn();
  render(
    <MarkdownListDialog
      title="Markdown のリスト番号"
      available
      close={close}
      editing={{ current: pane }}
      source={{
        model,
        version: model.getVersionId(),
        session: "test",
        path: "guide.md",
        line,
        listSelection,
        text,
      }}
    />,
  );
  return { model, pane, close };
}
const parser = vi.hoisted(() => ({
  failure: "",
  tasks: [] as {
    request: ListRequest;
    reply: (data: ListReply) => void;
    stop: ReturnType<typeof vi.fn>;
  }[],
}));
vi.mock("./markdownList.worker.ts?worker", () => ({
  default: class {
    constructor() {
      if (parser.failure === "起動") throw Error("startup");
    }
    onmessage?: (event: { data: ListReply }) => void;
    terminate = vi.fn();
    postMessage(request: ListRequest) {
      if (parser.failure === "送信") throw Error("send");
      parser.tasks.push({
        request,
        reply: (data) => this.onmessage?.({ data }),
        stop: this.terminate,
      });
    }
  },
}));
afterEach(() => {
  parser.tasks.length = 0;
  parser.failure = "";
});
const apply = () => screen.getByRole("button", { name: "反映" });
function finish() {
  const task = parser.tasks.at(-1)!;
  if ("format" in task.request) throw Error("番号の指定がありません");
  const { text, line, style, start } = task.request;
  act(() => task.reply({ plan: markdownListPlan(text, line, style, start) }));
}
it("桁が増えると子項目も字下げし、改行と行末の空白を保って一度で戻せる", async () => {
  const original = "9. A  \r\n9. B\r\n   - C";
  const { model, close } = open(original);
  finish();
  fireEvent.click(apply());
  expect(model.getValue()).toBe("9. A  \r\n10. B\r\n    - C");
  expect(close).toHaveBeenCalledOnce();
  await model.undo();
  expect(model.getValue()).toBe(original);
});
it.each(["本文", "版", "カーソル", "モデル", "IME の変換状態"])(
  "%s が変わった後はプレビューを適用しない",
  (kind) => {
    const { pane, model, close } = open();
    finish();
    const original = model.getValue();
    if (kind === "カーソル") pane.setPosition({ lineNumber: 2, column: 1 });
    else if (kind === "IME の変換状態")
      Object.defineProperty(pane, "inComposition", {
        value: true,
        configurable: true,
      });
    else if (kind === "モデル")
      pane.setModel(editor.createModel(original, "markdown"));
    else {
      model.setValue("変更");
      if (kind === "版") model.setValue(original);
    }
    const current = pane.getValue();
    fireEvent.click(apply());
    expect(screen.getByRole("alert").textContent).toContain("開き直");
    expect(pane.getValue()).toBe(current);
    expect(close).not.toHaveBeenCalled();
  },
);
it("開始番号や方式を変えたら前の解析を破棄し、範囲外なら解析しない", () => {
  const { model } = open();
  const old = parser.tasks[0];
  const input = screen.getByRole("textbox", { name: "開始番号" });
  fireEvent.change(input, { target: { value: "-1" } });
  expect(old.stop).toHaveBeenCalled();
  expect(parser.tasks).toHaveLength(1);
  expect(screen.getByRole("alert").textContent).toContain("999999999");
  fireEvent.change(input, { target: { value: "1" } });
  fireEvent.click(screen.getByRole("radio", { name: "同じ番号" }));
  finish();
  act(() => old.reply({ issue: "position" }));
  fireEvent.click(apply());
  expect(model.getValue()).toBe("1. A\r\n1. B\r\n   - C");
});
it.each([
  ["structure", "字下げ"],
  ["range", "999999999"],
  ["position", "カーソル"],
])("解析失敗 %s の理由を示し反映を防ぐ", (issue, message) => {
  open();
  act(() => parser.tasks[0].reply({ issue }));
  expect(screen.getByRole("alert").textContent).toContain(message);
  expect(apply().hasAttribute("disabled")).toBe(true);
});
it("解析が終わらない場合は停止し、適用を防ぐ", () => {
  vi.useFakeTimers();
  open();
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(parser.tasks[0].stop).toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("解析");
  expect(apply().hasAttribute("disabled")).toBe(true);
});
it("長すぎる原稿を解析せずに閉じられる", () => {
  const { close } = open("字".repeat(524289));
  expect(parser.tasks).toHaveLength(0);
  expect(screen.getByRole("alert").textContent).toContain("524,288");
  fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(close).toHaveBeenCalledOnce();
});
it("開始番号を変えずに方式だけ変え、変更がなければ反映を止める", () => {
  open("5. A\n5. B");
  finish();
  fireEvent.click(screen.getByRole("radio", { name: "同じ番号" }));
  finish();
  expect(screen.getByRole("textbox", { name: "開始番号" })).toHaveProperty(
    "value",
    "5",
  );
  expect(apply().hasAttribute("disabled")).toBe(true);
});
it("編集を拒否された場合は閉じずに理由を示す", () => {
  const { pane, close } = open();
  finish();
  vi.spyOn(pane, "executeEdits").mockReturnValue(false);
  fireEvent.click(apply());
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("反映できません");
});
it.each(["起動", "送信"])(
  "ワーカーの%sが失敗しても下書きを失わずに閉じられる",
  (failure) => {
    parser.failure = failure;
    const { model, close } = open("3. テスト");
    expect(screen.getByRole("alert").textContent).toContain("開き直");
    expect(model.getValue()).toBe("3. テスト");
    expect(apply().hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(close).toHaveBeenCalledOnce();
  },
);
it("初期値の読み込み中は番号を入力できず、初期値が届くと変更できる", () => {
  open();
  const start = screen.getByRole("textbox", { name: "開始番号" });
  expect(start).toHaveProperty("readOnly", true);
  finish();
  expect(start).toHaveProperty("readOnly", false);
  expect(start).toHaveProperty("value", "9");
});

it("逆向きの選択でも終端が次行の先頭ならその行は対象にしない", async () => {
  const { model, pane } = open(
    "一\r\n二\r\n\r\n三",
    1,
    new Selection(3, 1, 1, 1),
  );
  fireEvent.click(screen.getByRole("radio", { name: "チェックリスト" }));
  const task = parser.tasks.at(-1)!;
  expect(task.request).toMatchObject({ format: "task", line: 1, last: 2 });
  act(() =>
    task.reply({
      plan: {
        items: [
          { line: 1, before: "一", after: "- [ ] 一" },
          { line: 2, before: "二", after: "- [ ] 二" },
        ],
      },
    }),
  );
  fireEvent.click(apply());
  expect(model.getValue()).toBe("- [ ] 一\r\n- [ ] 二\r\n\r\n三");
  expect(pane.getSelection()?.getPosition()).toMatchObject({
    lineNumber: 1,
    column: 1,
  });
  await model.undo();
  expect(model.getValue()).toBe("一\r\n二\r\n\r\n三");
});
it("複数の選択を先頭の範囲だけに縮めない", () => {
  open("一\n二", 1, "multiple");
  expect(parser.tasks).toHaveLength(0);
  expect(screen.getByRole("alert").textContent).toContain("1か所");
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByText("開始番号")).toBeNull();
  expect(screen.queryByText(/行目のリスト/)).toBeNull();
});
it("同じ行の選択が変わったらプレビューを反映しない", () => {
  const { pane, model } = open("項目", 1, new Selection(1, 1, 1, 3));
  act(() =>
    parser.tasks[0].reply({
      plan: { items: [{ line: 1, before: "項目", after: "- 項目" }] },
    }),
  );
  pane.setSelection(new Selection(1, 2, 1, 3));
  fireEvent.click(apply());
  expect(model.getValue()).toBe("項目");
  expect(screen.getByRole("alert").textContent).toContain("開き直し");
});
