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
import { FileEditor } from "./FileEditor.tsx";
import { evaluateXml } from "./xpath.ts";
import type { XPathQuery, XPathResult } from "./xpathQuery.ts";

const { xpathWorkers, XPathWorker, workerFaults } = vi.hoisted(() => {
  const xpathWorkers: XPathWorker[] = [];
  const workerFaults = { constructor: false, send: false };
  class XPathWorker {
    onmessage?: (event: MessageEvent<XPathResult>) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    postMessage = vi.fn<(request: XPathQuery) => void>(() => {
      if (workerFaults.send)
        throw new DOMException("送信失敗", "DataCloneError");
    });
    terminate = vi.fn();

    constructor() {
      if (workerFaults.constructor)
        throw new DOMException("利用できません", "SecurityError");
      xpathWorkers.push(this);
    }

    reply(result: XPathResult) {
      this.onmessage?.(new MessageEvent("message", { data: result }));
    }
  }
  return { xpathWorkers, XPathWorker, workerFaults };
});
vi.mock("./xpath.worker.ts?worker", () => ({ default: XPathWorker }));

const saved = '<catalog><item id="a">保存済み</item></catalog>';
const xmlFileName = "catalog.xml";

beforeEach(() => {
  xpathWorkers.length = 0;
  workerFaults.constructor = false;
  workerFaults.send = false;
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

async function openXml(text = saved) {
  render(
    <FileEditor
      session="catalog"
      path={xmlFileName}
      after={text}
      openLocation={async () => false}
      structureTreeOpen={false}
      setStructureTreeOpen={() => {}}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "XPath" }));
  });
  const [pane] = editor.getEditors();
  if (!pane?.getModel()) throw Error("XML のエディターを開けませんでした。");
  const panel = within(screen.getByRole("region", { name: "XPath" }));
  const expression = panel.getByRole<HTMLInputElement>("textbox", {
    name: "XPath 3.1 の式",
  });
  const evaluate = panel.getByRole<HTMLButtonElement>("button", {
    name: "実行",
  });
  return { pane, panel, expression, evaluate };
}

function bindingsField(panel: ReturnType<typeof within>) {
  fireEvent.click(panel.getByText("名前空間", { exact: true }));
  return panel.getByRole("textbox", { name: "接頭辞=URI（1行に1件）" });
}

function pendingWorker() {
  const worker = xpathWorkers.at(-1);
  const query = worker?.postMessage.mock.lastCall?.[0];
  if (!worker || !query) throw Error("XPath の評価依頼がありません。");
  return { worker, query };
}

it("未保存の名前空間つき XML を評価し、ノード・数値・真偽値・空文字を区別して表示する", async () => {
  const { pane, panel, expression, evaluate } = await openXml();
  expect(document.activeElement).toBe(expression);
  expect(evaluate.disabled).toBe(true);
  fireEvent.change(expression, { target: { value: "  " } });
  expect(evaluate.disabled).toBe(true);
  fireEvent.submit(expression.closest("form")!);
  expect(xpathWorkers).toHaveLength(0);

  const draft =
    '<catalog xmlns="urn:catalog"><item id="b">作業中</item></catalog>';
  act(() => pane.getModel()?.setValue(draft));
  const bindings = bindingsField(panel);
  fireEvent.change(bindings, { target: { value: "c=urn:catalog" } });
  const query = "(//c:item, count(//c:item), boolean(//c:item), '')";
  fireEvent.change(expression, { target: { value: query } });
  fireEvent.click(evaluate);
  const running = pendingWorker();
  expect(running.query).toEqual({
    text: draft,
    expression: query,
    namespaces: "c=urn:catalog",
  });
  expect(evaluate.getAttribute("aria-disabled")).toBe("true");
  expect(panel.getByText("XPath を評価しています…")).toBeTruthy();
  fireEvent.click(evaluate);
  fireEvent.submit(expression.closest("form")!);
  expect(xpathWorkers).toHaveLength(1);

  const result = await evaluateXml(running.query);
  act(() => running.worker.reply(result));
  const results = within(panel.getByRole("region", { name: "XPath の結果" }));
  expect(results.getByText("4 件")).toBeTruthy();
  expect(
    results.getAllByRole("listitem").map((entry) => entry.textContent),
  ).toEqual([
    "/Q{urn:catalog}catalog[1]/Q{urn:catalog}item[1]作業中",
    "数値1",
    "真偽値true",
    "テキスト空の値",
  ]);
  expect(running.worker.terminate).toHaveBeenCalledOnce();

  fireEvent.change(bindings, { target: { value: "different=urn:catalog" } });
  expect(panel.queryByRole("region", { name: "XPath の結果" })).toBeNull();
  expect(expression.value).toBe(query);
});

it("本文を編集したら古い評価を止め、遅れて届いた応答を出さずに同じ式をやり直す", async () => {
  const { pane, panel, expression, evaluate } = await openXml();
  fireEvent.change(expression, { target: { value: "//item" } });
  fireEvent.click(evaluate);
  const first = pendingWorker();
  const updated = "<catalog><item>変更後</item></catalog>";
  act(() => pane.getModel()?.setValue(updated));
  expect(first.worker.terminate).toHaveBeenCalledOnce();
  expect(panel.getByRole("alert").textContent).toContain(
    "XML が更新されました",
  );
  const stale = await evaluateXml(first.query);
  act(() => first.worker.reply(stale));
  expect(panel.queryByRole("list")).toBeNull();
  expect(expression.value).toBe("//item");
  fireEvent.click(evaluate);
  const second = pendingWorker();
  const fresh = await evaluateXml(second.query);
  act(() => second.worker.reply(fresh));
  expect(panel.getByText("1 件")).toBeTruthy();
  expect(panel.getByText("変更後")).toBeTruthy();
  expect(panel.queryByRole("alert")).toBeNull();

  fireEvent.keyDown(expression, { key: "Escape", isComposing: true });
  expect(panel.getByText("変更後")).toBeTruthy();
  fireEvent.keyDown(expression, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "XPath" })).toBeNull();
  expect(pane.hasTextFocus()).toBe(true);
});

it("検索式やパネルを閉じる操作で評価を中止し、古い結果を表示しない", async () => {
  const { panel, expression, evaluate } = await openXml();
  fireEvent.change(expression, { target: { value: "//item" } });
  fireEvent.click(evaluate);
  const first = pendingWorker();
  fireEvent.change(expression, { target: { value: "'次の評価'" } });
  expect(first.worker.terminate).toHaveBeenCalledOnce();
  fireEvent.click(evaluate);
  const second = pendingWorker();
  fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
  expect(second.worker.terminate).toHaveBeenCalledOnce();

  const result = await evaluateXml(second.query);
  act(() => second.worker.reply(result));
  expect(screen.queryByRole("region", { name: "XPath" })).toBeNull();
});

it("2秒以内に返らなかった評価を終了し、それ以降の結果を表示しない", async () => {
  const { panel, expression, evaluate } = await openXml();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  fireEvent.change(expression, { target: { value: "//item" } });
  fireEvent.click(evaluate);
  const { worker, query } = pendingWorker();
  act(() => vi.advanceTimersByTime(1_999));
  expect(panel.getByText("XPath を評価しています…")).toBeTruthy();
  act(() => vi.advanceTimersByTime(1));
  expect(panel.getByRole("alert").textContent).toContain(
    "評価に時間がかかりすぎました",
  );
  expect(worker.terminate).toHaveBeenCalledOnce();
  const late = await evaluateXml(query);
  act(() => worker.reply(late));
  expect(panel.queryByRole("list")).toBeNull();
  expect(evaluate.disabled).toBe(false);
});

it("タイマーが先に実行されなくても、期限後の応答を結果として表示しない", async () => {
  const { panel, expression, evaluate } = await openXml();
  const clock = vi.spyOn(performance, "now").mockReturnValue(10);
  fireEvent.change(expression, { target: { value: "//item" } });
  fireEvent.click(evaluate);
  const { worker, query } = pendingWorker();
  const result = await evaluateXml(query);
  clock.mockReturnValue(2_010);
  act(() => worker.reply(result));
  expect(panel.getByRole("alert").textContent).toContain(
    "評価に時間がかかりすぎました",
  );
  expect(panel.queryByRole("list")).toBeNull();
});

it("評価中に別のモデルを開いたら、古い XML の応答を表示しない", async () => {
  const { pane, panel, expression, evaluate } = await openXml();
  fireEvent.change(expression, { target: { value: "//item" } });
  fireEvent.click(evaluate);
  const { worker, query } = pendingWorker();
  const result = await evaluateXml(query);
  const previous = pane.getModel();
  const replacement = editor.createModel("<other/>", "xml");
  try {
    act(() => pane.setModel(replacement));
    act(() => worker.reply(result));
    expect(panel.getByRole("alert").textContent).toContain(
      "XML が更新されました",
    );
    expect(panel.queryByRole("list")).toBeNull();
    expect(worker.terminate).toHaveBeenCalledOnce();
  } finally {
    act(() => pane.setModel(previous));
    replacement.dispose();
  }
});

it.each(["constructor", "send", "onerror", "onmessageerror"] as const)(
  "XPath の Worker で %s が失敗したときに再実行できる",
  async (stage) => {
    const { panel, expression, evaluate } = await openXml();
    fireEvent.change(expression, { target: { value: "//item" } });
    if (stage === "constructor" || stage === "send") workerFaults[stage] = true;
    fireEvent.click(evaluate);
    if (stage === "onerror" || stage === "onmessageerror") {
      const { worker } = pendingWorker();
      act(() => worker[stage]?.());
    }
    expect(panel.getByRole("alert").textContent).toContain(
      "評価を開始または完了できませんでした",
    );
    expect(evaluate.disabled).toBe(false);
    workerFaults.constructor = false;
    workerFaults.send = false;
    fireEvent.click(evaluate);
    const { worker, query } = pendingWorker();
    const result = await evaluateXml(query);
    act(() => worker.reply(result));
    expect(panel.getByText("保存済み")).toBeTruthy();
    expect(panel.queryByRole("alert")).toBeNull();
  },
);

it.each([
  {
    name: "式",
    text: saved,
    expression: " ".repeat(4096) + "1",
    bindings: "",
    message: "XPath 式が長すぎます",
  },
  {
    name: "名前空間",
    text: saved,
    expression: "//*",
    bindings: "c=" + "x".repeat(4095),
    message: "名前空間の設定が長すぎます",
  },
  {
    name: "本文",
    text: "<x>" + "文".repeat(524_282) + "</x>",
    expression: "//*",
    bindings: "",
    message: "XML が大きすぎます",
  },
])(
  "$name が上限を1 UTF-16コード単位超える時は Worker を起動しない",
  async ({ text, expression: value, bindings, message }) => {
    const { panel, expression, evaluate } = await openXml(text);
    fireEvent.change(expression, { target: { value } });
    if (bindings)
      fireEvent.change(bindingsField(panel), { target: { value: bindings } });
    fireEvent.click(evaluate);
    expect(panel.getByRole("alert").textContent).toContain(message);
    expect(xpathWorkers).toHaveLength(0);
  },
);

it.each([
  {
    text: "<catalog/>",
    expression: "//*",
    bindings: "invalid",
    message: "名前空間を「接頭辞=URI」で指定してください",
  },
  {
    text: "<catalog/>",
    expression: "//*",
    bindings: "fn=urn:catalog",
    message: "評価器の接頭辞と重複しています",
  },
  {
    text: "<!DOCTYPE catalog><catalog/>",
    expression: "//*",
    bindings: "",
    message: "DOCTYPE を含む XML は評価できません",
  },
  {
    text: "<catalog>",
    expression: "//*",
    bindings: "",
    message: "XML の構文を修正して再実行してください",
  },
  {
    text: "<catalog/>",
    expression: "//*[",
    bindings: "",
    message: "XPath 式を評価できません",
  },
  {
    text: "<catalog/>",
    expression: "count()",
    bindings: "",
    message: "関数を使用できません",
  },
  {
    text: "<catalog/>",
    expression: "fontoxpath:version()",
    bindings: "",
    message: "拡張関数や名前から関数を取得する式は評価できません",
  },
  {
    text: "<catalog/>",
    expression: "map{'id': 1}",
    bindings: "",
    message:
      "ノード、テキスト、数値、真偽値として表示できる結果を返してください",
  },
])(
  "XPath の失敗時に再試行の判断に必要な理由「$message」を表示する",
  async ({ text, expression: value, bindings, message }) => {
    const { panel, expression, evaluate } = await openXml(text);
    fireEvent.change(expression, { target: { value } });
    if (bindings)
      fireEvent.change(bindingsField(panel), { target: { value: bindings } });
    fireEvent.click(evaluate);
    const { worker, query } = pendingWorker();
    const result = await evaluateXml(query);
    act(() => worker.reply(result));
    expect(panel.getByRole("alert").textContent).toContain(message);
    expect(panel.queryByRole("list")).toBeNull();
  },
);

it("表示上限の先頭100件を返し、後続の行があることを表示する", async () => {
  const { panel, expression, evaluate } = await openXml();
  fireEvent.change(expression, { target: { value: "1 to 101" } });
  fireEvent.click(evaluate);
  const { worker, query } = pendingWorker();
  const result = await evaluateXml(query);
  act(() => worker.reply(result));
  const rows = panel.getAllByRole("listitem");
  expect(rows).toHaveLength(100);
  expect(rows[0]?.textContent).toBe("数値1");
  expect(rows.at(-1)?.textContent).toBe("数値100");
  expect(panel.getByText(/先頭 100 件を表示しています/)).toBeTruthy();
});

it("モデルを読めない間は評価を開始せず、本文が戻れば同じ式を実行できる", async () => {
  const { pane, panel, expression, evaluate } = await openXml();
  const model = pane.getModel();
  fireEvent.change(expression, { target: { value: "//item" } });
  act(() => pane.setModel(null));
  fireEvent.click(evaluate);
  expect(panel.getByRole("alert").textContent).toContain(
    "評価を開始または完了できませんでした",
  );
  expect(xpathWorkers).toHaveLength(0);

  act(() => pane.setModel(model));
  fireEvent.click(evaluate);
  const { worker, query } = pendingWorker();
  const result = await evaluateXml(query);
  act(() => worker.reply(result));
  expect(panel.getByText("保存済み")).toBeTruthy();
});
