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
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { JavaCodePatternReply } from "../../../src/modules/java/javaCodePatternChecks.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import { trackLineBookmarks } from "./lineBookmarkTracker.ts";
import { getDraft, putDraft } from "./drafts.ts";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));
const invoke = vi.fn<Window["grove"]["invoke"]>();
const text = "class Log { int value = log(log(1)); }";
const outer = { start: text.indexOf("log("), end: text.indexOf(";") };
const inner = { start: text.lastIndexOf("log("), end: outer.end - 1 };
const found = { kind: "matches", matches: [outer, inner], limited: false };

beforeEach(() => {
  stubMonacoEnvironment();
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  invoke.mockReset().mockResolvedValue(found);
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(writable: boolean, after = text) {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <SnippetLibrary>
      <FileEditor
        session="invoice"
        path="Log.java"
        after={after}
        onSave={writable ? save : undefined}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>,
  );
  const opener = await screen.findByRole("button", { name: "構文検索" });
  fireEvent.click(opener);
  const panel = within(screen.getByRole("region", { name: "構文検索" }));
  const search = panel.getByRole<HTMLButtonElement>("button", {
    name: "検索",
  });
  const pattern = panel.getByRole<HTMLTextAreaElement>("textbox", {
    name: "検索式",
  });
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!model) throw Error("Java のエディターが開いていません。");
  expect(document.activeElement).toBe(pattern);
  expect(search.disabled).toBe(true);
  fireEvent.change(pattern, { target: { value: "log($value$)" } });
  return { opener, panel, pane, model, search, pattern, save };
}

test("重複する候補を同時に選ばせず、検索結果に移動できる", async () => {
  const { panel, pane, model, search } = await open(true);
  await act(async () => {
    fireEvent.click(search);
  });
  const [outerCheck, innerCheck] =
    panel.getAllByRole<HTMLInputElement>("checkbox");
  fireEvent.click(outerCheck);
  expect(outerCheck.checked).toBe(true);
  expect(innerCheck.disabled).toBe(true);
  fireEvent.click(outerCheck);
  expect(innerCheck.disabled).toBe(false);
  fireEvent.click(innerCheck);
  expect(innerCheck.checked).toBe(true);
  expect(outerCheck.disabled).toBe(true);
  fireEvent.click(panel.getByRole("button", { name: /log\(1\)$/ }));
  expect(pane.getPosition()).toMatchObject(model.getPositionAt(inner.end));
  expect(model.getValue()).toBe(text);
});

test("読み取り専用の Java も検索し、置換操作を表示しない", async () => {
  const { opener, panel, search, save } = await open(false);
  await act(async () => {
    fireEvent.click(search);
  });
  expect(panel.getAllByRole("listitem")).toHaveLength(2);
  expect(panel.queryByRole("checkbox")).toBeNull();
  expect(panel.queryByRole("textbox", { name: "置換式" })).toBeNull();
  fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("region", { name: "構文検索" })).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(save).not.toHaveBeenCalled();
});

test("検索中に本文を変えると中止し、遅れて届いた旧版の結果を表示しない", async () => {
  const old = deferred<JavaCodePatternReply>();
  invoke.mockImplementation((operation) =>
    Promise.resolve(operation === "javaCodePattern" ? old.promise : undefined),
  );
  const { panel, model, search } = await open(true);
  fireEvent.click(search);
  expect(panel.getByRole("status").textContent).toBe("検索中…");
  const [, requestId] =
    invoke.mock.calls.find(([operation]) => operation === "javaCodePattern") ??
    [];
  act(() => model.setValue(text.replace("1", "2")));
  expect(invoke).toHaveBeenCalledWith("cancelJavaCodePattern", requestId);
  await act(async () => {
    old.resolve({ ...found, kind: "matches" });
  });
  expect(panel.getByRole("status").textContent).toContain("本文が変わりました");
  expect(panel.queryByRole("list")).toBeNull();
});

test("IME 変換中の Enter で検索せず、利用者が検索を中止できる", async () => {
  const reply = deferred<JavaCodePatternReply>();
  const { panel, pattern } = await open(false);
  invoke.mockImplementation((operation) =>
    operation === "javaCodePattern"
      ? reply.promise
      : Promise.reject(Error("中止要求の応答がありません")),
  );
  fireEvent.keyDown(pattern, {
    key: "Enter",
    ctrlKey: true,
    isComposing: true,
  });
  expect(invoke).not.toHaveBeenCalledWith(
    "javaCodePattern",
    expect.anything(),
    expect.anything(),
    expect.anything(),
  );
  fireEvent.keyDown(pattern, { key: "Enter", ctrlKey: true });
  const [, requestId] =
    invoke.mock.calls.find(([operation]) => operation === "javaCodePattern") ??
    [];
  expect(requestId).toBeTypeOf("string");
  fireEvent.click(panel.getByRole("button", { name: "中止" }));
  expect(invoke).toHaveBeenCalledWith("cancelJavaCodePattern", requestId);
  await act(async () => {
    reply.resolve({ ...found, kind: "matches" });
  });
  expect(panel.getByRole("status").textContent).toContain("中止しました");
  expect(panel.queryByRole("list")).toBeNull();
});

test("本文のバイト数が上限を超えたら IPC に送らない", async () => {
  const { panel, search } = await open(false, "森".repeat(180_000));
  fireEvent.click(search);
  expect(panel.getByRole("status").textContent).toContain("512 KiB");
  expect(
    invoke.mock.calls.some(([operation]) => operation === "javaCodePattern"),
  ).toBe(false);
});

test.each([
  ["source-syntax", "本文の Java 構文を修正"],
  ["pattern-syntax", "Java の式を1つ入力"],
  ["replacement-syntax", "置換式には対応する Java"],
  ["unbound-placeholder", "検索式で指定した名前"],
  ["unsafe-replacement", "丸括弧で囲み"],
  ["selection", "重複しない検索結果"],
  ["limit", "512 KiB"],
  ["replacement-limit", "置換後の本文"],
  ["depth-limit", "式の入れ子"],
  ["jdk", "JDK 17"],
  ["busy", "終わってから再試行"],
  ["cancelled", "中止しました"],
] as const)("解析結果 %s に応じた対応を表示する", async (kind, message) => {
  const { panel, search } = await open(false);
  invoke.mockResolvedValue({ kind });
  await act(async () => {
    fireEvent.click(search);
  });
  expect(panel.getByRole("status").textContent).toContain(message);
});

test("差分を確認した箇所にまとめて適用し、Undo で未保存の本文を戻す", async () => {
  const { panel, model, search, save } = await open(true);
  await act(async () => {
    fireEvent.click(search);
  });
  fireEvent.click(panel.getAllByRole("checkbox")[1]);
  fireEvent.change(panel.getByRole("textbox", { name: "置換式" }), {
    target: { value: "info($value$)" },
  });
  const compare = panel.getByRole("button", { name: "差分を確認" });
  invoke.mockResolvedValue({
    kind: "preview",
    edits: [{ ...inner, text: "log(1)" }],
  });
  await act(async () => {
    fireEvent.click(compare);
  });
  expect(panel.getByRole("status").textContent).toContain("変更はありません");
  invoke.mockResolvedValue({
    kind: "preview",
    edits: [{ ...inner, text: "info(1)" }],
  });
  fireEvent.click(compare);
  const rejected = await screen.findByRole("dialog", { name: "置換の差分" });
  fireEvent.click(within(rejected).getByRole("button", { name: "キャンセル" }));
  expect(screen.queryByRole("dialog", { name: "置換の差分" })).toBeNull();
  expect(model.getValue()).toBe(text);
  fireEvent.click(compare);
  const preview = await screen.findByRole("dialog", { name: "置換の差分" });
  expect(model.getValue()).toBe(text);
  expect(invoke).toHaveBeenLastCalledWith(
    "javaCodePattern",
    expect.any(String),
    "Log.java",
    {
      text,
      pattern: "log($value$)",
      replace: { expression: "info($value$)", ranges: [inner] },
    },
  );
  const apply = within(preview).getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  expect(model.getValue()).toBe("class Log { int value = log(info(1)); }");
  expect(panel.getByRole("status").textContent).toContain("置換を適用しました");
  expect(save).not.toHaveBeenCalled();
  await act(async () => {
    await model.undo();
  });
  expect(model.getValue()).toBe(text);
});

test("複数行にまたがる Java の呼び出しを置換しても変更のない行にブックマークが残る", async () => {
  const original =
    "class Log {\r\n  Object saved = log(\r\n    value\r\n  );\r\n}";
  const start = original.indexOf("log(");
  const selected = { start, end: original.indexOf(";") };
  const { panel, model, search } = await open(true, original);
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.attach("argument", 3);
    invoke.mockResolvedValueOnce({
      kind: "matches",
      matches: [selected],
      limited: false,
    });
    await act(async () => {
      fireEvent.click(search);
    });
    fireEvent.click(panel.getByRole("checkbox"));
    fireEvent.change(panel.getByRole("textbox", { name: "置換式" }), {
      target: { value: "logger.info(\n    $value$\n  )" },
    });
    invoke.mockResolvedValueOnce({
      kind: "preview",
      edits: [{ ...selected, text: "logger.info(\r\n    value\r\n  )" }],
    });
    fireEvent.click(panel.getByRole("button", { name: "差分を確認" }));
    const preview = await screen.findByRole("dialog", { name: "置換の差分" });
    const apply = within(preview).getByRole<HTMLButtonElement>("button", {
      name: "適用",
    });
    await waitFor(() => expect(apply.disabled).toBe(false));
    fireEvent.click(apply);
    expect(model.getValue()).toBe(original.replace("log(", "logger.info("));
    expect(bookmarks.line("argument")).toBe(3);
    await act(async () => {
      await model.undo();
    });
    expect(model.getValue()).toBe(original);
    expect(bookmarks.line("argument")).toBe(3);
  } finally {
    bookmarks.dispose();
  }
});

test("切り替えで本文が読み取り専用になった場合は表示済みの差分も適用しない", async () => {
  const { panel, pane, model, search, save } = await open(true);
  await act(async () => {
    fireEvent.click(search);
  });
  fireEvent.click(panel.getAllByRole("checkbox")[1]);
  fireEvent.change(panel.getByRole("textbox", { name: "置換式" }), {
    target: { value: "info($value$)" },
  });
  invoke.mockResolvedValue({
    kind: "preview",
    edits: [{ ...inner, text: "info(1)" }],
  });
  fireEvent.click(panel.getByRole("button", { name: "差分を確認" }));
  const preview = await screen.findByRole("dialog", { name: "置換の差分" });
  const apply = within(preview).getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  act(() => pane.updateOptions({ readOnly: true }));
  fireEvent.click(apply);
  expect(model.getValue()).toBe(text);
  expect(save).not.toHaveBeenCalled();
});

test("解析との通信が失敗しても、同じ式を検索し直せる", async () => {
  const { panel, search } = await open(false);
  invoke.mockRejectedValueOnce(Error("終了を受け取れませんでした"));
  await act(async () => {
    fireEvent.click(search);
  });
  expect(panel.getByRole("status").textContent).toContain(
    "Java の構文を確認できませんでした",
  );
  invoke.mockResolvedValueOnce({ ...found, limited: true });
  await act(async () => {
    fireEvent.click(search);
  });
  expect(panel.getByText("先頭100件を表示しています。")).toBeTruthy();
  expect(panel.getAllByRole("listitem")).toHaveLength(2);
});
