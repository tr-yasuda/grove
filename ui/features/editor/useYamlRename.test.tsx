// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { useYamlRename } from "./useYamlRename.tsx";
function Controls(props: Parameters<typeof useYamlRename>[0]) {
  const { action, panel } = useYamlRename(props);
  return (
    <>
      {action}
      {panel}
    </>
  );
}
import type {
  YamlRenameRequest,
  YamlRenameResult,
} from "./yamlRenameRequest.ts";
import { planYamlRename } from "./yamlRename.ts";

const workers: MockWorker[] = [];

class MockWorker {
  onmessage?: (event: MessageEvent<YamlRenameResult>) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  postMessage = vi.fn<(request: YamlRenameRequest) => void>();
  terminate = vi.fn();

  constructor() {
    workers.push(this);
  }

  respond() {
    const request = this.postMessage.mock.lastCall?.[0];
    if (!request) throw Error("YAML の解析要求がありません。");
    act(() =>
      this.onmessage?.(
        new MessageEvent("message", { data: planYamlRename(request) }),
      ),
    );
  }
}

vi.mock("./yamlRename.worker.ts?worker", () => ({
  default: class {
    constructor() {
      return new MockWorker();
    }
  },
}));

const source = "base: &old red\r\ncopy: *old\r\n";
const title = "YAML アンカー名を変更";

const action = () => screen.getByRole("button", { name: title });
const dialog = () => within(screen.getByRole("dialog", { name: title }));
const value = () => dialog().getByRole("textbox", { name: "新しい名前" });
const review = () => dialog().getByRole("button", { name: "差分を確認" });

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
  workers.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(sourceText = source) {
  const model = editor.createModel(sourceText, "yaml");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  const editorRef = { current: pane };
  pane.setSelection(new Selection(2, 7, 2, 11));
  const renderView = (diskText = sourceText, available = true) => (
    <Controls
      session="s"
      path="catalog.yaml"
      available={available}
      diskText={diskText}
      editorRef={editorRef}
    />
  );
  const view = render(renderView());
  return { ...view, host, model, pane, renderView };
}

function worker() {
  const current = workers.at(-1);
  if (!current) throw Error("YAML の解析 Worker がありません。");
  return current;
}

async function previewEdits() {
  fireEvent.click(review());
  worker().respond();
  const dialog = await screen.findByRole("dialog", { name: title });
  const apply = within(dialog).getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  return apply;
}

it("参照名全体の選択から定義と参照だけを変更して一度で戻す", async () => {
  const { model } = open();
  fireEvent.click(action());
  worker().respond();
  expect(value()).toHaveProperty("value", "old");
  fireEvent.change(value(), { target: { value: "新規" } });
  const apply = await previewEdits();
  expect(model.getValue()).toBe(source);
  fireEvent.click(apply);
  expect(model.getValue()).toBe("base: &新規 red\r\ncopy: *新規\r\n");
  await model.undo();
  expect(model.getValue()).toBe(source);
});
it.each(["選択", "版", "ディスク", "読み取り専用", "多重カーソル", "IME"])(
  "%sが変わったらプレビューを適用しない",
  async (kind) => {
    const { pane, model, rerender, renderView } = open();
    fireEvent.click(action());
    worker().respond();
    fireEvent.change(value(), { target: { value: "new" } });
    const apply = await previewEdits();
    if (kind === "選択") pane.setPosition({ lineNumber: 1, column: 1 });
    if (kind === "版") {
      model.setValue(source);
      pane.setSelection(new Selection(2, 7, 2, 11));
    }
    if (kind === "ディスク") rerender(renderView("other"));
    if (kind === "読み取り専用") pane.updateOptions({ readOnly: true });
    if (kind === "多重カーソル")
      pane.setSelections([
        new Selection(2, 7, 2, 11),
        new Selection(1, 1, 1, 1),
      ]);
    if (kind === "IME")
      Object.defineProperty(pane, "inComposition", {
        value: true,
        configurable: true,
      });
    fireEvent.click(apply);
    expect(screen.getByRole("alert").textContent).toContain("開き直");
    expect(model.getValue()).toBe(source);
  },
);
it("同名衝突は入力を保って再試行できる", () => {
  const { model } = open(source + "other: *new\r\n");
  fireEvent.click(action());
  worker().respond();
  fireEvent.change(value(), { target: { value: "new" } });
  fireEvent.keyDown(value(), { key: "Enter" });
  worker().respond();
  expect(screen.getByRole("alert").textContent).toContain("参照先");
  expect(value()).toHaveProperty("value", "new");
  fireEvent.change(value(), { target: { value: "safe" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "キャンセル" }));
  expect(model.getValue()).toBe(source + "other: *new\r\n");
});
it.each(["失敗", "期限切れ", "閉じる"])(
  "ワーカーの%s後に遅れた応答で原稿に変更を加えない",
  (kind) => {
    const { model } = open();
    vi.useFakeTimers();
    fireEvent.click(action());
    const pending = worker();
    if (kind === "閉じる")
      fireEvent.click(dialog().getByRole("button", { name: "キャンセル" }));
    else {
      act(() => {
        if (kind === "失敗") pending.onerror?.();
        else vi.advanceTimersByTime(3000);
      });
    }
    expect(screen.queryByRole("alert")?.textContent).toEqual(
      kind === "閉じる"
        ? undefined
        : "解析できませんでした。原稿は変わっていません。",
    );
    expect(pending.terminate).toHaveBeenCalledOnce();
    pending.respond();
    expect(screen.queryByRole("textbox", { name: "新しい名前" })).toBeNull();
    expect(model.getValue()).toBe(source);
  },
);
it("複数選択では一つの定義を推測しない", () => {
  const { pane } = open();
  pane.setSelections([new Selection(1, 8, 1, 8), new Selection(2, 8, 2, 8)]);
  fireEvent.click(action());
  expect(screen.getByRole("alert").textContent).toContain("カーソル");
  expect(workers).toHaveLength(0);
});
it("IME の変換中は名前を確定せず、変換後に差分を要求する", () => {
  const { pane } = open();
  fireEvent.click(action());
  worker().respond();
  const field = value();
  fireEvent.compositionStart(field);
  fireEvent.change(field, { target: { value: "共有" } });
  for (const key of ["Enter", "Escape", "a"]) fireEvent.keyDown(field, { key });
  fireEvent.click(review());
  expect(workers).toHaveLength(1);
  fireEvent.compositionEnd(field);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(workers).toHaveLength(2);
  pane.setPosition({ lineNumber: 1, column: 1 });
  worker().respond();
  expect(screen.getByRole("alert").textContent).toContain("開き直");
});
it("別の場所へ移ってからの要求はワーカーへ送らない", () => {
  const { pane } = open();
  fireEvent.click(action());
  worker().respond();
  fireEvent.change(value(), { target: { value: "new" } });
  pane.setPosition({ lineNumber: 1, column: 1 });
  fireEvent.click(review());
  expect(screen.getByRole("alert").textContent).toContain("開き直");
  expect(workers).toHaveLength(1);
});
it("本文の変換中、読み取り専用、過大な原稿では解析を開始しない", () => {
  const { pane, model } = open();
  pane.getDomNode()?.setAttribute("data-editor-composing", "true");
  fireEvent.click(action());
  expect(screen.queryByRole("dialog")).toBeNull();
  pane.getDomNode()?.removeAttribute("data-editor-composing");
  pane.updateOptions({ readOnly: true });
  fireEvent.click(action());
  expect(screen.queryByRole("dialog")).toBeNull();
  pane.updateOptions({ readOnly: false });
  vi.spyOn(model, "getValueLength").mockReturnValue(512 * 1024 + 1);
  fireEvent.click(action());
  expect(screen.getByRole("alert").textContent).toContain("短く");
  fireEvent.click(dialog().getByRole("button", { name: "エディターに戻る" }));
  expect(workers).toHaveLength(0);
});
it("別セッションに移れば前の原稿の応答を表示しない", () => {
  const { pane, rerender } = open();
  fireEvent.click(action());
  const pending = worker();
  rerender(
    <Controls
      session="next"
      path="catalog.yaml"
      available
      diskText={source}
      editorRef={{ current: pane }}
    />,
  );
  pending.respond();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(pending.terminate).toHaveBeenCalledOnce();
});
it("表示を閉じた後、読み取り専用に切り替えた原稿で F2 は動かない", async () => {
  const { pane, rerender, renderView } = open();
  await act(async () => {
    await pane.getAction("grove.yaml.rename")?.run();
  });
  worker().respond();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(renderView(source, false));
  expect(pane.getAction("grove.yaml.rename")).toBeNull();
});
it("回答を待つ間に読み取り専用になったら改名フォームを開かない", () => {
  const { pane } = open();
  fireEvent.click(action());
  pane.updateOptions({ readOnly: true });
  worker().respond();
  expect(screen.getByRole("alert").textContent).toContain("開き直");
  expect(screen.queryByRole("textbox", { name: "新しい名前" })).toBeNull();
});
it("名前の中で差分が分かれても、定義と参照334件をその名前ごとに適用できる", async () => {
  const before = "aaaaa_keep_bbbbb_keep_ccccc";
  const after = "xxxxx_keep_yyyyy_keep_zzzzz";
  const text = [
    "root: &" + before + " 1",
    ...Array.from(
      { length: 333 },
      (_, i) => "unchanged" + i + ": value\nkey" + i + ": *" + before,
    ),
  ].join("\n");
  const { pane, model } = open(text);
  pane.setPosition({ lineNumber: 1, column: 8 });
  fireEvent.click(action());
  worker().respond();
  fireEvent.change(value(), { target: { value: after } });
  fireEvent.click(await previewEdits());
  expect(model.getValue()).toBe(text.replaceAll(before, after));
  await model.undo();
  expect(model.getValue()).toBe(text);
});
