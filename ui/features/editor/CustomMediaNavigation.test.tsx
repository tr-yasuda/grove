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
import { useCustomMediaNavigation } from "./CustomMediaNavigation.tsx";
import { findCustomMediaDeclarations } from "./customMedia.ts";

const { workers, SearchWorker, workerFailure } = vi.hoisted(() => {
  class SearchWorker {
    onmessage?: (
      event: MessageEvent<ReturnType<typeof findCustomMediaDeclarations>>,
    ) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    terminate = vi.fn();
    postMessage = vi.fn<(request: { source: string; cursor: number }) => void>(
      () => {
        if (workerFailure.stage === "send") throw new Error("送信できません");
      },
    );

    constructor() {
      if (workerFailure.stage === "start") throw new Error("開始できません");
      workers.push(this);
    }
  }
  const workers: SearchWorker[] = [];
  const workerFailure: { stage?: "start" | "send" } = {};
  return { workers, SearchWorker, workerFailure };
});
vi.mock("./customMedia.worker.ts?worker", () => ({ default: SearchWorker }));

const title = "カスタムメディアの宣言を探す";
const saved = "@custom-media --point true;\n@media (--point) {}";

beforeEach(() => {
  workers.length = 0;
  workerFailure.stage = undefined;
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) pane.dispose();
  for (const model of editor.getModels()) model.dispose();
  vi.unstubAllGlobals();
});

function openEditor(source = saved) {
  const host = document.createElement("div");
  const model = editor.createModel(source);
  const pane = editor.create(host, { model });
  pane.setPosition({ lineNumber: 2, column: 10 });
  const paneRef = { current: pane };
  function Document({ path }: { path: string }) {
    const { toolbar, panel } = useCustomMediaNavigation(
      "session",
      path,
      true,
      paneRef,
      ({ line, column }) =>
        pane.setPosition({ lineNumber: line, column: column ?? 1 }),
    );
    return (
      <>
        {toolbar}
        {panel}
      </>
    );
  }
  const view = render(<Document path="first.pcss" />);
  return {
    model,
    pane,
    switchFile: (path: string) => view.rerender(<Document path={path} />),
  };
}

function pendingWorker() {
  const worker = workers.at(-1);
  const request = worker?.postMessage.mock.lastCall?.[0];
  if (!worker || !request) throw new Error("Worker に解析を依頼していません。");
  return { worker, request };
}

async function reply({ worker, request }: ReturnType<typeof pendingWorker>) {
  await act(async () => {
    const data = findCustomMediaDeclarations(request.source, request.cursor);
    worker.onmessage?.(new MessageEvent("message", { data }));
  });
}

it("検索中に本文を編集すると古い応答を捨て、新しい本文の宣言に移動する", async () => {
  const { model, pane } = openEditor();
  const action = screen.getByRole("button", { name: title });
  fireEvent.click(action);
  expect(
    within(screen.getByRole("region", { name: title })).getByRole("status")
      .textContent,
  ).toBe("CSS を検索しています…");
  const previous = pendingWorker();
  const draft = `/* 新しい行 */\n${saved}`;
  act(() => model.setValue(draft));
  pane.setPosition({ lineNumber: 3, column: 10 });
  expect(previous.worker.terminate).toHaveBeenCalledOnce();
  await reply(previous);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 3, column: 10 });
  expect(screen.queryByRole("region", { name: title })).toBeNull();

  fireEvent.click(action);
  await reply(pendingWorker());
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 15 });
  expect(model.getValue()).toBe(draft);
});

it("検索上限を超える編集中の本文は Worker に送らず理由を表示する", () => {
  openEditor(`${saved}\n/*${"a".repeat(512 * 1024)}*/`);
  fireEvent.click(screen.getByRole("button", { name: title }));
  expect(
    within(screen.getByRole("region", { name: title })).getByRole("alert")
      .textContent,
  ).toBe("CSS の本文が検索上限を超えています。");
  expect(workers).toHaveLength(0);
});

it("応答と本文の編集が同時に起きても古い候補を表示しない", async () => {
  const source = `${saved}\n@custom-media --point false;`;
  const { model, pane } = openEditor(source);
  fireEvent.click(screen.getByRole("button", { name: title }));
  const { worker, request } = pendingWorker();
  await act(async () => {
    worker.onmessage?.(
      new MessageEvent("message", {
        data: findCustomMediaDeclarations(request.source, request.cursor),
      }),
    );
    model.setValue(`${source}\n/*追加*/`);
    pane.setPosition({ lineNumber: 2, column: 10 });
  });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 10 });
});

it("別のファイルを開くと前の検索を中断し、新しいモデルだけを調べる", async () => {
  const { pane, switchFile } = openEditor();
  const action = screen.getByRole("button", { name: title });
  fireEvent.click(action);
  const previous = pendingWorker();
  switchFile("other.postcss");
  expect(previous.worker.terminate).toHaveBeenCalledOnce();
  const replacement = editor.createModel(
    "/* 別ファイル */\n@media (--point) {}",
  );
  act(() => pane.setModel(replacement));
  pane.setPosition({ lineNumber: 2, column: 10 });
  await reply(previous);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  fireEvent.click(action);
  await reply(pendingWorker());
  const panel = within(screen.getByRole("region", { name: title }));
  expect(panel.getByRole("status").textContent).toBe(
    "このファイルに一致する宣言がありません。",
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 10 });
  fireEvent.click(action);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("対象外の位置ではカーソルを動かさず、IME 変換中は検索を始めない", async () => {
  const { pane } = openEditor();
  const action = screen.getByRole("button", { name: title });
  pane.getDomNode()?.setAttribute("data-editor-composing", "");
  fireEvent.click(action);
  expect(workers).toHaveLength(0);
  pane.getDomNode()?.removeAttribute("data-editor-composing");
  pane.setPosition({ lineNumber: 1, column: 17 });
  fireEvent.click(action);
  await reply(pendingWorker());
  const panel = screen.getByRole("region", { name: title });
  expect(within(panel).getByRole("status").textContent).toBe(
    "@media のカスタムメディア名にカーソルを置いてください。",
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 1, column: 17 });
  fireEvent.keyDown(panel, { key: "Tab" });
  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(screen.getByRole("region", { name: title })).toBe(panel);
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("候補を100件に絞ったことを表示し、最後の候補を選べる", async () => {
  const declarations = Array.from(
    { length: 101 },
    (_, index) => `@custom-media --point (width > ${index}px);`,
  );
  const { model, pane } = openEditor(
    [...declarations, "@media (--point) {}"].join("\n"),
  );
  pane.setPosition({ lineNumber: 102, column: 10 });
  fireEvent.click(screen.getByRole("button", { name: title }));
  await reply(pendingWorker());
  const panel = within(screen.getByRole("region", { name: title }));
  expect(panel.getByRole("status").textContent).toBe(
    "先頭の 100 件を表示しています。",
  );
  expect(panel.getAllByRole("listitem")).toHaveLength(100);
  fireEvent.click(panel.getByRole("button", { name: /100:15.*99px/ }));
  expect(pane.getPosition()).toMatchObject({ lineNumber: 100, column: 15 });
  expect(model.getValue()).toBe(
    [...declarations, "@media (--point) {}"].join("\n"),
  );
});

it("検索上限と等しい本文は検索し、閉じる操作で検索を中止する", () => {
  openEditor(`${saved}\n/*${"a".repeat(512 * 1024 - saved.length - 5)}*/`);
  fireEvent.click(screen.getByRole("button", { name: title }));
  const panel = within(screen.getByRole("region", { name: title }));
  expect(panel.queryByRole("status")?.textContent).toBe(
    "CSS を検索しています…",
  );
  const { worker, request } = pendingWorker();
  expect(request.source).toHaveLength(512 * 1024);
  fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it.each(["start", "send", "error", "messageerror"] as const)(
  "Worker の %s 失敗を表示して本文に留まる",
  async (stage) => {
    const { pane } = openEditor();
    if (stage === "start" || stage === "send") workerFailure.stage = stage;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: title }));
      if (stage === "error") pendingWorker().worker.onerror?.();
      if (stage === "messageerror") pendingWorker().worker.onmessageerror?.();
    });
    const panel = within(screen.getByRole("region", { name: title }));
    expect(panel.getByRole("alert").textContent).toBe(
      "カスタムメディアを検索できませんでした。",
    );
    expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 10 });
    expect(workers.map((worker) => worker.terminate.mock.calls.length)).toEqual(
      stage === "start" ? [] : [1],
    );
  },
);

it.each(["cursor", "selection", "composition"] as const)(
  "検索中の %s 操作は後着の単一候補より優先する",
  async (operation) => {
    const { pane } = openEditor();
    fireEvent.click(screen.getByRole("button", { name: title }));
    const previous = pendingWorker();
    act(() => {
      if (operation === "cursor")
        pane.setPosition({ lineNumber: 2, column: 12 });
      if (operation === "selection")
        pane.setSelection({
          startLineNumber: 2,
          startColumn: 9,
          endLineNumber: 2,
          endColumn: 10,
        });
      if (operation === "composition")
        pane.trigger("keyboard", "compositionStart", {});
    });
    expect(previous.worker.terminate).toHaveBeenCalledOnce();
    await reply(previous);
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    expect(pane.getPosition()?.lineNumber).toBe(2);
    if (operation === "composition")
      pane.trigger("keyboard", "compositionEnd", {});
  },
);
