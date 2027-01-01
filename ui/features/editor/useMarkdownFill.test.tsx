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
import { useMarkdownFill } from "./useMarkdownFill.tsx";
import { trackLineBookmarks } from "./lineBookmarkTracker.ts";
import type { FillReply } from "./markdownFill.worker.ts";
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
  receive: undefined as ((event: { data: FillReply }) => void) | undefined,
}));
vi.mock("./markdownFill.worker.ts?worker", () => ({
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
  const { action, panel } = useMarkdownFill("session", path, true, editing);
  return (
    <>
      {action}
      {panel}
    </>
  );
}
function open(selection = new Selection(3, 13, 3, 13), text = source) {
  const model = editor.createModel(text, "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  pane.setSelection(selection);
  const view = render(<Controls pane={pane} path="draft.md" />);
  fireEvent.click(
    screen.getByRole("button", { name: "Markdown の段落を折り返す" }),
  );
  return { model, pane, view };
}
const source = "# 準備\r\n\r\nalpha bravo charlie\r\n\r\n最後";
const result = {
  first: 3,
  last: 3,
  before: "alpha bravo charlie",
  after: "alpha bravo\ncharlie",
};
function reply(plan = result) {
  act(() => port.receive?.({ data: { plan } }));
}
function width(value: string) {
  fireEvent.change(screen.getByRole("spinbutton", { name: "折り返し幅" }), {
    target: { value },
  });
}
function apply() {
  fireEvent.click(screen.getByRole("button", { name: "反映" }));
}
it("カーソルの単語の位置を保ち、隣の段落と CRLF を変えず、一度で戻す", async () => {
  const { model, pane } = open();
  width("12");
  expect(port.send).toHaveBeenLastCalledWith({
    text: source.replaceAll("\r\n", "\n"),
    line: 3,
    width: 12,
    tabSize: model.getOptions().tabSize,
  });
  expect(port.terminate).toHaveBeenCalledTimes(1);
  reply();
  expect(model.getValue()).toBe(source);
  apply();
  expect(model.getValue()).toBe(
    source.replace("bravo charlie", "bravo\r\ncharlie"),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 4, column: 1 });
  await model.undo();
  expect(model.getValue()).toBe(source);
});
it.each(["9", "09", "241", "11.5", ""])(
  "幅が不正なときは解析を止める（%s）",
  (value) => {
    open();
    reply();
    width(value);
    expect(screen.getByRole("alert").textContent).toContain("10");
    expect(port.send).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "反映" })).toHaveProperty(
      "disabled",
      true,
    );
  },
);
it.each(["カーソル", "版", "IME", "読み取り専用"])(
  "%sが変わったら反映しない",
  (kind) => {
    const { pane, model } = open();
    reply();
    if (kind === "カーソル") pane.setPosition({ lineNumber: 3, column: 1 });
    if (kind === "版") {
      model.setValue(source);
      pane.setPosition({ lineNumber: 3, column: 13 });
    }
    if (kind === "IME")
      Object.defineProperty(pane, "inComposition", {
        value: true,
        configurable: true,
      });
    if (kind === "読み取り専用") pane.updateOptions({ readOnly: true });
    apply();
    expect(model.getValue()).toBe(source);
    expect(screen.getByRole("alert").textContent).toContain("開き直");
  },
);
it("選択中はカーソル位置の段落だけを変えない", () => {
  open(new Selection(1, 1, 3, 1));
  expect(port.start).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("カーソル");
});
it.each(["起動", "送信", "時間切れ"])(
  "解析の%sで原稿を残し、幅を変えて確認し直せる",
  (kind) => {
    vi.useFakeTimers();
    const fail = () => {
      throw Error("worker");
    };
    if (kind === "起動") port.start.mockImplementationOnce(fail);
    if (kind === "送信") port.send.mockImplementationOnce(fail);
    const { model } = open();
    if (kind === "時間切れ") act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByRole("alert").textContent).toContain("解析");
    expect(model.getValue()).toBe(source);
    width("12");
    reply();
    expect(screen.getByRole("button", { name: "反映" })).toHaveProperty(
      "disabled",
      false,
    );
  },
);
it("他の文書に移ったら元の文書用の解析を停止する", () => {
  const { pane, view } = open();
  view.rerender(<Controls pane={pane} path="next.md" />);
  expect(port.terminate).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("適用を拒否されたら閉じずに知らせる", () => {
  const { pane, model } = open();
  reply();
  vi.spyOn(pane, "executeEdits").mockReturnValue(false);
  apply();
  expect(screen.getByRole("alert").textContent).toContain("変更できません");
  expect(model.getValue()).toBe(source);
});
it("同一の折り返しは再適用しない", () => {
  open();
  reply({ ...result, after: result.before });
  expect(screen.getByRole("button", { name: "反映" })).toHaveProperty(
    "disabled",
    true,
  );
});
it.each([{ before: "別" }, { after: "違う本文" }, { first: 0 }, { last: 6 }])(
  "対象の段落と異なる置換は反映しない（%#）",
  (change) => {
    const { model } = open();
    reply({ ...result, ...change });
    apply();
    expect(model.getValue()).toBe(source);
    expect(screen.getByRole("alert").textContent).toContain("開き直");
  },
);

it("原稿の先頭に丸められる範囲外の行を使わない", () => {
  const { model } = open(new Selection(1, 1, 1, 1), result.before);
  reply({ ...result, first: 0, last: 1 });
  apply();
  expect(model.getValue()).toBe(result.before);
  expect(screen.getByRole("alert").textContent).toContain("開き直");
});
it("複数行を折り返してもブックマークは行頭の語を追い、Undo で元に戻る", async () => {
  const before = "alpha bravo\ncharlie delta epsilon";
  const { model } = open(new Selection(2, 1, 2, 1), before);
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.attach("mark", 2);
    width("10");
    reply({
      first: 1,
      last: 2,
      before,
      after: "alpha\nbravo\ncharlie\ndelta\nepsilon",
    });
    apply();
    expect(model.getValue()).toBe("alpha\nbravo\ncharlie\ndelta\nepsilon");
    expect((await bookmarks.snapshotForSave()).get("mark")).toBe(3);
    await model.undo();
    expect(model.getValue()).toBe(before);
    expect(bookmarks.line("mark")).toBe(2);
  } finally {
    bookmarks.dispose();
  }
});
it("タブの桁をプレビューと合わせ、幅設定が変わったら反映を止める", () => {
  const { model } = open();
  reply();
  expect(screen.getByText(/alpha bravo/).style.tabSize).toBe(
    String(model.getOptions().tabSize),
  );
  model.updateOptions({ tabSize: model.getOptions().tabSize + 1 });
  apply();
  expect(model.getValue()).toBe(source);
});
it("1000か所の変更を一括置換にまとめず、原稿を残す", () => {
  const before = "abc ".repeat(1000) + "xyz";
  const { model } = open(new Selection(1, 1, 1, 1), before);
  reply({ first: 1, last: 1, before, after: before.replaceAll(" ", "\n") });
  apply();
  expect(model.getValue()).toBe(before);
  expect(screen.getByRole("alert").textContent).toContain("999");
  width("240");
  reply({ first: 1, last: 1, before, after: before.replace(" ", "\n") });
  apply();
  expect(model.getValue()).toBe(before.replace(" ", "\n"));
});
