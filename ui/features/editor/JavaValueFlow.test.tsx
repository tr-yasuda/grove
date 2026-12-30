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
import type {
  JavaValueFlowPoint,
  JavaValueFlowResult,
} from "../../../src/modules/java/javaValueFlowContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import { getDraft, putDraft } from "./drafts.ts";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const locale = vi.hoisted(() => ({ english: false }));
vi.mock("../../shared/ja.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/ja.ts")>()),
  tr: (ja: string, en: string) => (locale.english ? en : ja),
}));

const invoke = vi.fn<Window["grove"]["invoke"]>();
const save = vi.fn().mockResolvedValue(undefined);
const saved = [
  "class Log {",
  "  int get(int input) {",
  "    int copy = input;",
  "    return copy;",
  "  }",
  "}",
].join("\n");
const draft = saved.replace("int copy = input", "int copy = input + 7");
const parameter = { start: 26, end: 31 };
const assignment = { start: 43, end: 59 };
const addition = { start: 58, end: 59 };
const inputRead = { start: 50, end: 55 };
const target = { start: 72, end: 76 };
const returned = { start: 65, end: 77 };
const flow = {
  kind: "flow",
  target,
  origins: [
    { kind: "parameter", ...parameter },
    { kind: "write", ...assignment },
    { kind: "read", ...inputRead },
    { kind: "literal", ...addition },
  ],
  uses: [
    { kind: "return", ...returned },
    { kind: "read", ...target },
  ],
} satisfies JavaValueFlowResult;

beforeEach(() => {
  stubMonacoEnvironment();
  locale.english = false;
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  invoke.mockReset().mockResolvedValue(undefined);
  save.mockClear();
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const actionName = () =>
  locale.english ? "Trace Java value" : "Java の値をたどる";
const opener = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: actionName() });
const panel = () => within(screen.getByRole("region", { name: actionName() }));

function file({
  session = "invoice",
  path = "src/Log.java",
  text = saved,
} = {}) {
  return (
    <SnippetLibrary>
      <FileEditor
        session={session}
        path={path}
        after={text}
        onSave={save}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>
  );
}

async function open(options?: Parameters<typeof file>[0]) {
  const rendered = render(file(options));
  await screen.findByRole("button", { name: actionName() });
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!model) throw Error("Java のエディターが開いていません。");
  return { ...rendered, pane, model };
}

function replyWith(reply: JavaValueFlowResult | Promise<JavaValueFlowResult>) {
  invoke.mockImplementation((operation: string) =>
    Promise.resolve(operation === "javaValueFlow" ? reply : undefined),
  );
}

function requestId() {
  const request = invoke.mock.calls.find(
    ([operation]) => operation === "javaValueFlow",
  );
  expect(request?.[1]).toBeTypeOf("string");
  return request?.[1];
}

test("未保存の本文の選択位置を調べ、結果を選ぶと該当箇所にフォーカスが戻る", async () => {
  const { pane, model } = await open();
  act(() => {
    model.setValue(draft);
    pane.setSelection({
      startLineNumber: 4,
      startColumn: 12,
      endLineNumber: 4,
      endColumn: 14,
    });
  });
  const reply = deferred<JavaValueFlowResult>();
  replyWith(reply.promise);

  const actions = screen.getByRole("button", { name: "このファイルの操作" });
  fireEvent.click(actions);
  const search = screen.getByRole("searchbox", {
    name: "ファイルの操作を検索",
  });
  fireEvent.change(search, { target: { value: "出どころ" } });
  fireEvent.click(opener());

  expect(actions.getAttribute("aria-expanded")).toBe("false");
  expect(invoke).toHaveBeenCalledWith(
    "javaValueFlow",
    expect.any(String),
    "Log.java",
    { text: draft, offset: 74 },
  );
  expect(opener().disabled).toBe(true);
  expect(panel().getByRole("status").textContent).toBe(
    "値の流れを調べています。",
  );
  const close = panel().getByRole("button", { name: "閉じる" });
  expect(document.activeElement).toBe(close);

  await act(async () => reply.resolve(flow));

  expect(panel().getByRole("status").textContent).toBe(
    "出どころ 4 件、使用先 2 件。",
  );
  const origins = within(panel().getByRole("group", { name: "出どころ" }));
  expect(
    origins.getByRole("button", { name: /引数の宣言 · 2:15\s*input/ }),
  ).toBeTruthy();
  expect(
    origins.getByRole("button", { name: /代入 · 3:9\s*copy = input \+ 7/ }),
  ).toBeTruthy();
  expect(
    origins.getByRole("button", { name: /読み取り · 3:16\s*input/ }),
  ).toBeTruthy();
  expect(
    origins.getByRole("button", { name: /リテラル · 3:24\s*7/ }),
  ).toBeTruthy();
  const uses = within(panel().getByRole("group", { name: "使用先" }));
  fireEvent.click(
    uses.getByRole("button", { name: /戻り値 · 4:5\s*return copy;/ }),
  );
  expect(pane.getSelection()).toMatchObject({
    startLineNumber: 4,
    startColumn: 5,
    endLineNumber: 4,
    endColumn: 17,
  });
  expect(pane.hasTextFocus()).toBe(true);
  expect(model.getValue()).toBe(draft);
  expect(save).not.toHaveBeenCalled();

  fireEvent.keyDown(close, { key: "Escape", isComposing: true });
  expect(screen.getByRole("region", { name: actionName() })).toBeTruthy();
  fireEvent.keyDown(close, { key: "Escape" });
  expect(screen.queryByRole("region", { name: actionName() })).toBeNull();
  expect(document.activeElement).toBe(opener());
});

test("英語の一覧で条件とメソッドの外に値が渡る箇所を見分けられる", async () => {
  locale.english = true;
  const source = `class Log {
  RuntimeException last;
  void record() {
    RuntimeException pending = load();
    if (pending != null) {
      last = pending;
      audit(pending);
      pending.getMessage();
      throw pending;
    }
  }
  RuntimeException load() { return new IllegalStateException(); }
  void audit(RuntimeException error) {}
}`;
  const point = (
    kind: JavaValueFlowPoint["kind"],
    excerpt: string,
    after?: string,
  ) => {
    const start = source.indexOf(excerpt, after ? source.indexOf(after) : 0);
    return { kind, start, end: start + excerpt.length };
  };
  const { pane } = await open({ text: source });
  act(() => pane.setPosition({ lineNumber: 4, column: 23 }));
  const declaration = source.indexOf("pending");
  replyWith({
    kind: "flow",
    target: { start: declaration, end: declaration + "pending".length },
    origins: [point("external", "load()")],
    uses: [
      point("condition", "(pending != null)"),
      point("store", "last = pending"),
      point("argument", "pending", "audit(pending)"),
      point("receiver", "pending", "pending.getMessage()"),
      point("throw", "throw pending;"),
    ],
  });

  fireEvent.click(opener());

  const origins = await panel().findByRole("group", { name: "Origins" });
  expect(
    within(origins).getByRole("button", {
      name: /Value from outside the trace · 4:32\s*load\(\)/,
    }),
  ).toBeTruthy();
  const uses = within(panel().getByRole("group", { name: "Uses" }));
  expect(uses.getByRole("button", { name: /Condition · 5:8/ })).toBeTruthy();
  expect(
    uses.getByRole("button", { name: /Store outside the trace · 6:7/ }),
  ).toBeTruthy();
  expect(uses.getByRole("button", { name: /Input · 7:13/ })).toBeTruthy();
  expect(uses.getByRole("button", { name: /Receiver · 8:7/ })).toBeTruthy();
  expect(uses.getByRole("button", { name: /Throw · 9:7/ })).toBeTruthy();
  expect(panel().getByText(/Calls mark boundaries/)).toBeTruthy();
});

test("編集後に古い結果が届いても表示せず、調べ直すと現在の位置を送る", async () => {
  const { pane, model } = await open();
  act(() => {
    model.setValue(draft);
    pane.setPosition({ lineNumber: 4, column: 13 });
  });
  const previous = deferred<JavaValueFlowResult>();
  replyWith(previous.promise);
  fireEvent.click(opener());
  const previousId = requestId();
  act(() => {
    model.setValue(
      draft.replace("copy", "total").replace("return copy", "return total"),
    );
    pane.setPosition({ lineNumber: 4, column: 12 });
  });
  expect(invoke).toHaveBeenCalledWith("cancelJavaValueFlow", previousId);
  expect(panel().getByRole("status").textContent).toContain(
    "本文が変わりました",
  );

  const latest = deferred<JavaValueFlowResult>();
  replyWith(latest.promise);
  fireEvent.click(panel().getByRole("button", { name: "調べ直す" }));
  expect(invoke).toHaveBeenCalledWith(
    "javaValueFlow",
    expect.any(String),
    "Log.java",
    { text: model.getValue(), offset: 73 },
  );
  const requests = invoke.mock.calls.filter(
    ([operation]) => operation === "javaValueFlow",
  );
  expect(requests[1]?.[1]).not.toBe(previousId);
  await act(async () => previous.resolve(flow));
  expect(panel().getByRole("status").textContent).toContain("調べています");

  await act(async () => latest.resolve({ kind: "unresolved" }));
  expect(panel().getByRole("status").textContent).toContain(
    "参照先を解決できません",
  );
  expect(panel().queryByRole("list")).toBeNull();
});

test("表示済みの移動先は本文を変更すると使えなくなる", async () => {
  const { pane, model } = await open();
  act(() => {
    model.setValue(draft);
    pane.setPosition({ lineNumber: 4, column: 13 });
  });
  replyWith(flow);
  fireEvent.click(opener());
  await panel().findByRole("button", { name: /戻り値/ });

  act(() => model.setValue("// 追加した行\n" + draft));

  expect(panel().getByRole("status").textContent).toContain(
    "本文が変わりました",
  );
  expect(panel().queryByRole("button", { name: /戻り値/ })).toBeNull();
  expect(model.getValue()).toBe("// 追加した行\n" + draft);
});

test("中止の応答を受け取れなくても結果を表示せず、閉じると操作に戻れる", async () => {
  await open();
  const reply = deferred<JavaValueFlowResult>();
  invoke.mockImplementation((operation: string) => {
    if (operation === "javaValueFlow") return reply.promise;
    if (operation === "cancelJavaValueFlow")
      return Promise.reject(Error("中止要求の応答がありません"));
    return Promise.resolve(undefined);
  });
  fireEvent.click(opener());
  const id = requestId();

  fireEvent.click(panel().getByRole("button", { name: "中止" }));

  expect(invoke).toHaveBeenCalledWith("cancelJavaValueFlow", id);
  await act(async () => reply.resolve(flow));
  expect(panel().getByRole("status").textContent).toBe(
    "値の解析を中止しました。",
  );
  expect(panel().queryByRole("list")).toBeNull();
  fireEvent.click(panel().getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("region", { name: actionName() })).toBeNull();
  expect(document.activeElement).toBe(opener());
});

test.each([
  ["別ファイル", { path: "src/Other.java" }],
  ["同じパスの別セッション", { session: "report" }],
] as const)("%s を開くと前の結果は現れない", async (_destination, next) => {
  const { rerender } = await open();
  const oldReply = deferred<JavaValueFlowResult>();
  replyWith(oldReply.promise);
  fireEvent.click(opener());
  const id = requestId();

  rerender(file({ ...next, text: saved.replace("input", "other") }));
  await screen.findByRole("button", { name: actionName() });
  expect(invoke).toHaveBeenCalledWith("cancelJavaValueFlow", id);
  await act(async () => oldReply.resolve(flow));

  expect(screen.queryByRole("region", { name: actionName() })).toBeNull();
  expect(opener().disabled).toBe(false);
});

test("512 KiB を超える UTF-8 の本文を解析に送らない", async () => {
  await open({ text: "森".repeat(180_000) });

  fireEvent.click(opener());

  expect(panel().getByRole("status").textContent).toContain("上限を超えました");
  expect(invoke).not.toHaveBeenCalledWith(
    "javaValueFlow",
    expect.anything(),
    expect.anything(),
    expect.anything(),
  );
});

test.each([
  ["selection", "名前にカーソルを置いてください"],
  ["source-syntax", "構文を修正してから調べ直してください"],
  ["unsupported", "使用先を確認できない Java 構文"],
  ["unreachable", "到達する経路がありません"],
  ["uninitialized", "ここでは値が入っていません"],
  ["limit", "上限を超えました"],
  ["depth-limit", "入れ子が深く"],
  ["jdk", "JDK 17 以降"],
  ["timeout", "時間内に終わりませんでした"],
  ["busy", "終わってから調べ直してください"],
  ["cancelled", "中止しました"],
] as const)("解析状態 %s のときに理由を表示する", async (kind, message) => {
  await open();
  invoke.mockResolvedValue({ kind });

  fireEvent.click(opener());

  expect(await panel().findByText(new RegExp(message))).toBe(
    panel().getByRole("status"),
  );
  expect(panel().queryByRole("list")).toBeNull();
});

test("英語で通信エラーを案内し、調べ直すと出どころと使用先がない状態を示す", async () => {
  locale.english = true;
  const { pane, model } = await open();
  act(() => {
    model.setValue(draft);
    pane.setPosition({ lineNumber: 4, column: 13 });
  });
  invoke.mockRejectedValueOnce(Error("応答がありません"));

  fireEvent.click(opener());

  await panel().findByText(
    "Could not trace the Java value. Check the JDK and file.",
  );
  replyWith({ kind: "flow", target, origins: [], uses: [] });
  fireEvent.click(panel().getByRole("button", { name: "Trace again" }));

  await panel().findByText("No origins within this method.");
  expect(panel().getByText("No uses within this method.")).toBeTruthy();
  expect(panel().getByRole("status").textContent).toBe("0 origins, 0 uses.");
});
