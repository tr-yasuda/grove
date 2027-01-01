// @vitest-environment jsdom
import { useRef } from "react";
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
import { useJsonSchema } from "./useJsonSchema.tsx";
const workers = vi.hoisted(
  () =>
    [] as {
      terminate: ReturnType<typeof vi.fn>;
      onmessage?: (event: { data: unknown }) => void;
      onerror?: () => void;
    }[],
);
vi.mock("./jsonSchema.worker.ts?worker", () => ({
  default: class {
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      workers.push(this);
    }
  },
}));
vi.mock("../../shared/bridge.ts", () => ({ call: async () => "{}" }));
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
  workers.length = 0;
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function Controls({
  pane,
  session,
}: {
  pane: editor.IStandaloneCodeEditor;
  session: string;
}) {
  const ref = useRef(pane);
  const { panel, action } = useJsonSchema(
    session,
    "config.json",
    undefined,
    ref,
    true,
  );
  return (
    <>
      {action}
      {panel}
    </>
  );
}
async function open() {
  const host = document.createElement("div");
  document.body.append(host);
  const model = editor.createModel('{"a":1,"b":2}', "json");
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  const view = render(<Controls pane={pane} session="a" />);
  fireEvent.click(screen.getByRole("button", { name: "JSON スキーマ" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox"), {
    target: { value: "rules.json" },
  });
  await act(async () => {
    fireEvent.click(dialog.getByRole("button", { name: "適用" }));
  });
  return { pane, model, view };
}
function report(data: unknown) {
  act(() => workers.at(-1)?.onmessage?.({ data }));
}
it("警告を本文順に巡回して解除し、同じファイルの本文を維持する", async () => {
  const { pane, model } = await open();
  expect(screen.getByText("検査中…")).toBeTruthy();
  report({
    diagnostics: [
      { start: 11, end: 12, message: "b" },
      { start: 5, end: 6, message: "a" },
      { start: 5, end: 6, message: "another" },
    ],
  });
  for (const value of ["1", "2", "1"]) {
    fireEvent.click(screen.getByRole("button", { name: "警告 3 件" }));
    expect(model.getValueInRange(pane.getSelection()!)).toBe(value);
  }
  fireEvent.click(screen.getByRole("button", { name: "解除" }));
  expect(screen.queryByText(/rules.json/)).toBeNull();
  expect(model.getValue()).toBe('{"a":1,"b":2}');
  expect(editor.getModelMarkers({ resource: model.uri })).toHaveLength(0);
});
it("同名のファイルに移動すると検査を止め、元のセッションへ戻っても自動では再適用しない", async () => {
  const { pane, view } = await open();
  view.rerender(<Controls pane={pane} session="b" />);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  report({ diagnostics: [] });
  view.rerender(<Controls pane={pane} session="a" />);
  expect(screen.queryByText(/rules.json/)).toBeNull();
  expect(workers).toHaveLength(1);
});
it("検査が成立しない理由を表示し、再読み込み時に古い結果を残さない", async () => {
  await open();
  for (const [issue, expected] of [
    ["schema", "形式"],
    ["syntax", "構文"],
    ["conflict", "$schema"],
    ["reference", "参照"],
    ["unsupported", "Draft 7"],
    ["limit", "上限"],
  ]) {
    report({ issue, diagnostics: [] });
    expect(screen.getByRole("status").textContent).toContain(expected);
    fireEvent.click(screen.getByRole("button", { name: /rules.json/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    });
    expect(screen.getByRole("status").textContent).toContain("検査中");
  }
  report({ diagnostics: [] });
  expect(screen.getByRole("status").textContent).toContain("問題なし");
});
it("ワーカーのエラーと時間超過を区別し、警告数を残さない", async () => {
  await open();
  act(() => workers[0].onerror?.());
  expect(screen.getByRole("status").textContent).toContain("開始できません");
  fireEvent.click(screen.getByRole("button", { name: /rules.json/ }));
  vi.useFakeTimers();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
  });
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByRole("status").textContent).toContain("時間内");
});
