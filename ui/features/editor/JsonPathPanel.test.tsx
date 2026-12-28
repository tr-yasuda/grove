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
import { jsonDefaults } from "monaco-editor/languages/features/json/register.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { FileEditor } from "./FileEditor.tsx";
import { evaluateJsonPath } from "./jsonPath.ts";
import type { JsonPathQuery, JsonPathResult } from "./jsonPathQuery.ts";

const { workers, JsonPathWorker } = vi.hoisted(() => {
  const workers: JsonPathWorker[] = [];
  class JsonPathWorker {
    onmessage?: (event: MessageEvent<JsonPathResult>) => void;
    onerror?: (event: ErrorEvent) => void;
    onmessageerror?: () => void;
    postMessage = vi.fn<(query: JsonPathQuery) => void>();
    terminate = vi.fn();

    constructor() {
      workers.push(this);
    }
  }
  return { workers, JsonPathWorker };
});
vi.mock("./jsonPath.worker.ts?worker", () => ({ default: JsonPathWorker }));

const saved = '{\n  "orders": [{"id": "saved"}]\n}';

beforeEach(() => {
  workers.length = 0;
  stubMonacoEnvironment();
  jsonDefaults.setModeConfiguration({});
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

async function openJson(text = saved) {
  render(
    <FileEditor
      session="orders"
      path="orders.JSON"
      after={text}
      openLocation={async () => false}
      structureTreeOpen={false}
      setStructureTreeOpen={() => {}}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "JSONPath" }));
  });
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!model) throw Error("JSON のエディターを開けませんでした。");
  const panel = within(screen.getByRole("region", { name: "JSONPath" }));
  const expression = panel.getByRole<HTMLInputElement>("textbox", {
    name: "JSONPath の式",
  });
  const evaluate = panel.getByRole<HTMLButtonElement>("button", {
    name: "実行",
  });
  return { pane, model, panel, expression, evaluate };
}

function pendingWorker() {
  const worker = workers.at(-1);
  const query = worker?.postMessage.mock.lastCall?.[0];
  if (!worker || !query) throw Error("JSONPath の評価依頼がありません。");
  return { worker, query };
}

function deliverReply({ worker, query }: ReturnType<typeof pendingWorker>) {
  const data = evaluateJsonPath(query);
  act(() => worker.onmessage?.(new MessageEvent("message", { data })));
}

it("未保存の JSON を評価し、選んだ値の位置から編集を続けられる", async () => {
  const { pane, model, panel, expression, evaluate } = await openJson();
  expect(document.activeElement).toBe(expression);
  expect(evaluate.disabled).toBe(true);

  const draft = saved.replace("saved", "draft");
  act(() => model.setValue(draft));
  fireEvent.change(expression, { target: { value: "$.orders[*].id" } });
  fireEvent.click(evaluate);
  const running = pendingWorker();
  expect(running.query).toEqual({ text: draft, expression: "$.orders[*].id" });
  expect(evaluate.disabled).toBe(true);
  expect(panel.getByRole("status").textContent).toBe(
    "JSONPath を評価しています…",
  );

  deliverReply(running);
  expect(panel.getByRole("status").textContent).toBe("1 件");
  const selected = panel.getByRole("button", { name: /2 行・21 列/ });
  expect(selected.textContent).toContain("$['orders'][0]['id']");
  expect(selected.textContent).toContain('"draft"');
  fireEvent.click(selected);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 21 });
  expect(pane.hasTextFocus()).toBe(true);
  expect(model.getValue()).toBe(draft);

  fireEvent.keyDown(expression, { key: "Escape", isComposing: true });
  expect(panel.getByRole("status").textContent).toBe("1 件");
  fireEvent.keyDown(expression, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "JSONPath" })).toBeNull();
  expect(pane.hasTextFocus()).toBe(true);
});

it("評価中に本文を変更すると古い応答を無視し、同じ式を再実行できる", async () => {
  const { model, panel, expression, evaluate } = await openJson();
  fireEvent.change(expression, { target: { value: "$.orders[0].id" } });
  fireEvent.click(evaluate);
  const previous = pendingWorker();
  act(() => model.setValue(saved.replace("saved", "updated")));
  expect(previous.worker.terminate).toHaveBeenCalledOnce();
  expect(panel.getByRole("alert").textContent).toContain(
    "JSON が更新されました",
  );
  expect(expression.value).toBe("$.orders[0].id");

  fireEvent.click(evaluate);
  const current = pendingWorker();
  deliverReply(previous);
  expect(panel.getByRole("status").textContent).toBe(
    "JSONPath を評価しています…",
  );
  expect(panel.queryByRole("list")).toBeNull();
  deliverReply(current);
  expect(panel.getByText('"updated"')).toBeTruthy();
});

it("式の変更とパネルを閉じる操作で評価を中止できる", async () => {
  const { panel, expression, evaluate } = await openJson();
  fireEvent.change(expression, { target: { value: "$.orders" } });
  fireEvent.click(evaluate);
  const previous = pendingWorker();
  fireEvent.change(expression, { target: { value: "$.missing" } });
  deliverReply(previous);
  expect(previous.worker.terminate).toHaveBeenCalledOnce();
  expect(panel.queryByRole("status")).toBeNull();

  fireEvent.click(evaluate);
  const current = pendingWorker();
  fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
  expect(current.worker.terminate).toHaveBeenCalledOnce();
  deliverReply(current);
  expect(screen.queryByRole("region", { name: "JSONPath" })).toBeNull();
});

it("期限を迎えた評価を終了し、応答が後から届いても結果を表示しない", async () => {
  const { panel, expression, evaluate } = await openJson();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  fireEvent.change(expression, { target: { value: "$.orders" } });
  fireEvent.click(evaluate);
  const running = pendingWorker();
  act(() => vi.advanceTimersByTime(1_999));
  expect(panel.getByRole("status").textContent).toBe(
    "JSONPath を評価しています…",
  );
  act(() => vi.advanceTimersByTime(1));
  expect(running.worker.terminate).toHaveBeenCalledOnce();
  deliverReply(running);
  expect(panel.getByRole("alert").textContent).toContain(
    "評価が時間切れになりました",
  );
  expect(panel.queryByRole("list")).toBeNull();
  expect(evaluate.disabled).toBe(false);
});

it("Worker の実行に失敗しても同じ式を再実行できる", async () => {
  const { panel, expression, evaluate } = await openJson();
  fireEvent.change(expression, { target: { value: "$.orders[0].id" } });
  fireEvent.click(evaluate);
  const failed = pendingWorker();
  const error = new ErrorEvent("error", { cancelable: true });
  act(() => failed.worker.onerror?.(error));
  expect(failed.worker.terminate).toHaveBeenCalledOnce();
  expect(error.defaultPrevented).toBe(true);
  expect(panel.getByRole("alert").textContent).toContain(
    "評価を開始または完了できませんでした",
  );

  fireEvent.click(evaluate);
  deliverReply(pendingWorker());
  expect(panel.queryByRole("alert")).toBeNull();
  expect(panel.getByText('"saved"')).toBeTruthy();
});

it.each([
  {
    text: saved,
    query: "$" + " ".repeat(4_096),
    message: "JSONPath の式が長すぎます",
  },
  {
    text: '"' + "文".repeat(524_287) + '"',
    query: "$",
    message: "JSON が大きすぎます",
  },
])(
  "上限を1コード単位超えた入力に「$message」と表示し、Worker に渡さない",
  async ({ text, query, message }) => {
    const { panel, expression, evaluate } = await openJson(text);
    fireEvent.change(expression, { target: { value: query } });
    fireEvent.click(evaluate);
    expect(panel.getByRole("alert").textContent).toContain(message);
    expect(workers).toHaveLength(0);
  },
);

it("結果がない場合、表示上限を超えた場合、構文エラーを区別する", async () => {
  const text = JSON.stringify(Array.from({ length: 101 }, (_, index) => index));
  const { panel, expression, evaluate } = await openJson(text);
  fireEvent.change(expression, { target: { value: "$[101]" } });
  fireEvent.click(evaluate);
  deliverReply(pendingWorker());
  expect(panel.getByRole("status").textContent).toBe("0 件");
  expect(panel.queryByRole("list")).toBeNull();

  fireEvent.change(expression, { target: { value: "$[*]" } });
  fireEvent.click(evaluate);
  deliverReply(pendingWorker());
  expect(panel.getAllByRole("listitem")).toHaveLength(100);
  expect(panel.getByRole("status").textContent).toContain(
    "先頭 100 件を表示しています",
  );

  fireEvent.change(expression, { target: { value: "$[" } });
  fireEvent.click(evaluate);
  deliverReply(pendingWorker());
  expect(panel.getByRole("alert").textContent).toContain(
    "RFC 9535 の構文を確認してください",
  );
  expect(panel.queryByRole("list")).toBeNull();
});
