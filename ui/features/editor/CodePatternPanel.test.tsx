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
import { findCodePattern } from "./codePattern.ts";
import type {
  CodePatternQuery,
  CodePatternResult,
} from "./codePatternQuery.ts";
import { FileEditor } from "./FileEditor.tsx";

const { workers, workerFailure, TestWorker } = vi.hoisted(() => {
  const workers: TestWorker[] = [];
  const workerFailure: { stage?: "start" | "send" } = {};
  class TestWorker {
    onmessage?: (event: MessageEvent<CodePatternResult>) => void;
    onerror?: (event: ErrorEvent) => void;
    onmessageerror?: () => void;
    postMessage = vi.fn<(query: CodePatternQuery) => void>(() => {
      if (workerFailure.stage === "send") throw Error("送信に失敗");
    });
    terminate = vi.fn();

    constructor() {
      if (workerFailure.stage === "start") throw Error("起動に失敗");
      workers.push(this);
    }
  }
  return { workers, workerFailure, TestWorker };
});
vi.mock("./codePattern.worker.ts?worker", () => ({ default: TestWorker }));

beforeEach(() => {
  workers.length = 0;
  workerFailure.stage = undefined;
  stubMonacoEnvironment();
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({}),
    on: () => () => {},
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const saved =
  'const description = "report(order.id)";\n// report(order.id)\n  report( order.id );\n';

function openEditor(path = "orders.ts", after = saved) {
  const rendered = render(
    <FileEditor
      session="orders"
      path={path}
      after={after}
      openLocation={async () => false}
      structureTreeOpen={false}
      setStructureTreeOpen={() => {}}
    />,
  );
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!pane || !model) throw Error("エディターを開けませんでした。");
  return { pane, model, ...rendered };
}

function searchPanel() {
  const trigger = screen.getByRole("button", { name: "構文検索" });
  fireEvent.click(trigger);
  const panel = within(screen.getByRole("region", { name: "構文検索" }));
  const example = panel.getByRole<HTMLTextAreaElement>("textbox", {
    name: "コード例",
  });
  const search = panel.getByRole<HTMLButtonElement>("button", { name: "検索" });
  return { panel, example, search, trigger };
}

function currentSearch() {
  const worker = workers.at(-1);
  const query = worker?.postMessage.mock.lastCall?.[0];
  if (!worker || !query) throw Error("構文検索が開始されていません。");
  return { worker, query };
}

function deliver({ worker, query }: ReturnType<typeof currentSearch>) {
  act(() =>
    worker.onmessage?.(
      new MessageEvent("message", { data: findCodePattern(query) }),
    ),
  );
}

it("コード例を構文で照合し、文字列とコメントを除いて一致位置へ移動する", () => {
  const { pane, model } = openEditor();
  const { panel, example, search } = searchPanel();
  expect(document.activeElement).toBe(example);
  expect(search.disabled).toBe(true);
  fireEvent.keyDown(example, { key: "Enter", ctrlKey: true });
  expect(workers).toHaveLength(0);

  fireEvent.change(example, { target: { value: "report(order.id)" } });
  fireEvent.click(search);
  const running = currentSearch();
  expect(running.query.text).toBe(saved);
  fireEvent.keyDown(example, { key: "Enter", ctrlKey: true });
  expect(workers).toHaveLength(1);
  deliver(running);

  expect(panel.getByRole("status").textContent).toBe("1 件");
  const match = panel.getByRole("button", { name: /3 行・3 列/ });
  expect(match.textContent).toContain("report( order.id )");
  fireEvent.click(match);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 3, column: 3 });
  expect(pane.hasTextFocus()).toBe(true);
  expect(model.getValue()).toBe(saved);
});

it("編集中の本文で検索し、古い応答を受け取っても現在の結果とカーソルを保つ", () => {
  const { pane, model } = openEditor();
  const { panel, example, search } = searchPanel();
  const draft = saved + "report(draft.id);\n";
  act(() => model.setValue(draft));
  fireEvent.change(example, { target: { value: "report($id$)" } });
  fireEvent.click(search);
  const old = currentSearch();
  expect(old.query.text).toBe(draft);

  act(() => model.setValue("\n" + draft));
  expect(old.worker.terminate).toHaveBeenCalledOnce();
  expect(panel.getByRole("alert").textContent).toContain("本文が変わりました");
  fireEvent.click(search);
  const fresh = currentSearch();
  deliver(old);
  expect(panel.getByRole("status").textContent).toBe("検索中…");
  expect(panel.queryByRole("list")).toBeNull();
  deliver(fresh);
  expect(panel.getByRole("status").textContent).toBe("2 件");
  const result = panel.getByRole("button", { name: /5 行・1 列/ });
  fireEvent.click(result);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 5, column: 1 });

  act(() => model.setValue(draft));
  expect(panel.queryByRole("list")).toBeNull();
  expect(panel.getByRole("alert").textContent).toContain("本文が変わりました");
  expect(example.value).toBe("report($id$)");
  expect(model.getValue()).toBe(draft);
});

it("コード例の編集と閉じる操作で旧検索を取り消し、IME 変換中はパネルを閉じない", () => {
  const { pane } = openEditor();
  const { panel, example, search, trigger } = searchPanel();
  fireEvent.change(example, { target: { value: "report(order.id)" } });
  fireEvent.click(search);
  const old = currentSearch();

  fireEvent.change(example, { target: { value: "report(missing)" } });
  expect(old.worker.terminate).toHaveBeenCalledOnce();
  fireEvent.click(search);
  const fresh = currentSearch();
  deliver(old);
  expect(panel.getByRole("status").textContent).toBe("検索中…");
  fireEvent.keyDown(example, { key: "Escape", isComposing: true });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(example, { key: "Escape" });
  expect(fresh.worker.terminate).toHaveBeenCalledOnce();
  deliver(fresh);
  expect(screen.queryByRole("region", { name: "構文検索" })).toBeNull();
  expect(pane.hasTextFocus()).toBe(true);
});

it("検索を開始・実行できなかったときに理由を表示し、同じコード例で再試行できる", () => {
  openEditor();
  const { panel, example, search } = searchPanel();
  fireEvent.change(example, { target: { value: "report(order.id)" } });

  for (const stage of ["start", "send"] as const) {
    workerFailure.stage = stage;
    fireEvent.click(search);
    expect(panel.getByRole("alert").textContent).toContain(
      "検索を完了できませんでした",
    );
    expect(search.disabled).toBe(false);
  }

  workerFailure.stage = undefined;
  fireEvent.click(search);
  const corrupted = currentSearch();
  act(() => corrupted.worker.onmessageerror?.());
  expect(corrupted.worker.terminate).toHaveBeenCalledOnce();
  expect(panel.getByRole("alert").textContent).toContain(
    "検索を完了できませんでした",
  );

  fireEvent.click(search);
  const crashed = currentSearch();
  const error = new ErrorEvent("error", { cancelable: true });
  act(() => crashed.worker.onerror?.(error));
  expect(error.defaultPrevented).toBe(true);
  expect(crashed.worker.terminate).toHaveBeenCalledOnce();
  expect(panel.getByRole("alert").textContent).toContain(
    "検索を完了できませんでした",
  );

  fireEvent.click(search);
  deliver(currentSearch());
  expect(panel.getByRole("status").textContent).toBe("1 件");
});

it("期限切れの検索を終了し、遅れて届いた結果を表示しない", () => {
  openEditor();
  vi.useFakeTimers();
  const { panel, example, search } = searchPanel();
  fireEvent.change(example, { target: { value: "report(order.id)" } });
  fireEvent.click(search);
  const first = currentSearch();
  act(() => vi.advanceTimersByTime(5_000));
  expect(first.worker.terminate).toHaveBeenCalledOnce();
  deliver(first);
  expect(panel.getByRole("alert").textContent).toContain("時間切れ");
  expect(panel.queryByRole("list")).toBeNull();

  fireEvent.click(search);
  const second = currentSearch();
  const start = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(start + 5_001);
  deliver(second);
  expect(second.worker.terminate).toHaveBeenCalledOnce();
  expect(panel.getByRole("alert").textContent).toContain("時間切れ");
  expect(panel.queryByRole("list")).toBeNull();
});

it("変換開始から確定まで通常のキー通知が届いても検索や閉じる操作を実行しない", () => {
  openEditor();
  const { panel, example, trigger } = searchPanel();
  fireEvent.change(example, { target: { value: "report(order.id)" } });
  fireEvent.compositionStart(example);
  fireEvent.keyDown(example, { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(example, { key: "Escape" });
  expect(workers).toHaveLength(0);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.compositionEnd(example);
  fireEvent.keyDown(example, { key: "Enter", metaKey: true });
  deliver(currentSearch());
  expect(panel.getByRole("status").textContent).toBe("1 件");
});

it("ファイルの版が異なる応答や結果の選択を拒否する", () => {
  const { pane, model } = openEditor();
  const { panel, example, search } = searchPanel();
  fireEvent.change(example, { target: { value: "report($_$)" } });
  fireEvent.click(search);
  const old = currentSearch();
  const version = vi
    .spyOn(model, "getVersionId")
    .mockReturnValue(model.getVersionId() + 1);
  deliver(old);
  expect(panel.getByRole("alert").textContent).toContain("本文が変わりました");
  expect(panel.queryByRole("list")).toBeNull();

  fireEvent.click(search);
  deliver(currentSearch());
  version.mockReturnValue(model.getVersionId() + 1);
  const initialPosition = pane.getPosition();
  fireEvent.click(panel.getByRole("button", { name: /3 行・3 列/ }));
  expect(panel.getByRole("alert").textContent).toContain("本文が変わりました");
  expect(pane.getPosition()).toEqual(initialPosition);
});

it("構文エラーと0件の結果を区別し、上限に達した一覧は件数を示す", () => {
  const text = "report(order.id);\n".repeat(101);
  const { model } = openEditor("orders.ts", text);
  const { panel, example, search } = searchPanel();
  function find(pattern: string) {
    fireEvent.change(example, { target: { value: pattern } });
    fireEvent.click(search);
    deliver(currentSearch());
  }

  find("report(");
  expect(panel.getByRole("alert").textContent).toContain("コード例の構文");
  find("absent()");
  expect(panel.getByRole("status").textContent).toBe("0 件");
  expect(panel.queryByRole("list")).toBeNull();
  find("report($_$)");
  expect(panel.getByRole("status").textContent).toContain("先頭 100 件");
  expect(panel.getAllByRole("listitem")).toHaveLength(100);
  expect(panel.getByRole("button", { name: /100 行・1 列/ })).toBeTruthy();
  expect(panel.queryByRole("button", { name: /101 行・1 列/ })).toBeNull();

  act(() => model.setValue("report("));
  find("report($_$)");
  expect(panel.getByRole("alert").textContent).toContain("ファイルの構文");
});

it("長すぎるコード例と本文を Worker に渡さない", () => {
  const { pane, model } = openEditor("large.ts", "//" + " ".repeat(512 * 1024));
  const { panel, example, search, trigger } = searchPanel();
  fireEvent.change(example, {
    target: { value: " ".repeat(4096) + "report(1)" },
  });
  fireEvent.click(search);
  expect(panel.getByRole("alert").textContent).toContain(
    "コード例が長すぎます",
  );
  fireEvent.change(example, { target: { value: "report($_$)" } });
  fireEvent.click(search);
  expect(panel.getByRole("alert").textContent).toContain("本文が大きすぎます");

  act(() => pane.setModel(null));
  fireEvent.click(search);
  expect(panel.getByRole("alert").textContent).toContain(
    "検索を完了できませんでした",
  );
  expect(workers).toHaveLength(0);

  act(() => pane.setModel(model));
  fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("region", { name: "構文検索" })).toBeNull();
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(pane.hasTextFocus()).toBe(true);
});

it("構文検索を JavaScript と TypeScript のエディターに表示する", () => {
  const js = openEditor("orders.js");
  expect(searchPanel().trigger.getAttribute("aria-expanded")).toBe("true");
  js.unmount();

  openEditor("orders.json", "{}");
  expect(screen.queryByRole("button", { name: "構文検索" })).toBeNull();
});
