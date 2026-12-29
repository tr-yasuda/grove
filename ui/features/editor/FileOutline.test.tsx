// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { useFileOutline } from "./FileOutline.tsx";
import { options } from "./monaco.ts";

function FileOutline({
  language,
  editorRef,
}: {
  language: string;
  editorRef: React.RefObject<editor.IStandaloneCodeEditor | null>;
}) {
  const outline = useFileOutline(language, editorRef);
  return (
    <>
      {outline.toolbar}
      {outline.notice}
    </>
  );
}

beforeEach(stubMonacoEnvironment);

afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) {
    const host = pane.getContainerDomNode();
    pane.dispose();
    host.remove();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openEditor(isSupported: () => boolean, run = vi.fn(async () => {})) {
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, {
    ...options,
    value: "function original() {}\n",
    language: "plaintext",
  });
  vi.spyOn(pane, "getAction").mockReturnValue({
    id: "editor.action.quickOutline",
    label: "Go to Symbol",
    alias: "Go to Symbol",
    metadata: undefined,
    isSupported,
    run,
  });
  const view = render(
    <FileOutline language="javascript" editorRef={{ current: pane }} />,
  );
  return {
    pane,
    run,
    view,
    button: screen.getByRole("button", { name: "ファイル構造" }),
  };
}

it("構造の読み込みが終わると本文のエディターにフォーカスして定義一覧を開く", async () => {
  let ready = false;
  const { button, pane, run } = openEditor(() => ready);
  vi.useFakeTimers();

  fireEvent.click(button);
  expect(screen.getByText("構造を読み込み中…").closest("output")?.hidden).toBe(
    false,
  );
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(run).not.toHaveBeenCalled();

  ready = true;
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(pane.hasTextFocus()).toBe(true);
  expect(run).toHaveBeenCalledOnce();
  expect(button.getAttribute("aria-busy")).toBe("false");
});

it.each(["Escape", "フォーカス移動", "画面を離れる"])(
  "読み込み中に %s で待機を終えると、遅れて準備ができても一覧を開かない",
  async (cancel) => {
    let ready = false;
    const { button, pane, run, view } = openEditor(() => ready);
    vi.useFakeTimers();
    fireEvent.click(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(button.getAttribute("aria-busy")).toBe("true");

    if (cancel === "Escape") {
      fireEvent.keyDown(button, { key: "Escape" });
    } else if (cancel === "フォーカス移動") {
      act(() => button.blur());
    } else {
      view.unmount();
    }
    expect(pane.hasTextFocus()).toBe(cancel === "Escape");

    ready = true;
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(run).not.toHaveBeenCalled();
    expect(screen.queryByText("構造を読み込み中…")).toBeNull();
  },
);

it("言語サービスが5秒で準備できなくても再操作で一覧を開ける", async () => {
  let ready = false;
  const { button, run } = openEditor(() => ready);
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  fireEvent.click(button);
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(
    screen.getByText("ファイル構造をもう一度開いてください。"),
  ).toBeDefined();
  expect(run).not.toHaveBeenCalled();

  ready = true;
  await act(() => fireEvent.click(button));
  expect(run).toHaveBeenCalledOnce();
  expect(
    screen.queryByText("ファイル構造をもう一度開いてください。"),
  ).toBeNull();
});

it("定義一覧を開けなかったときにエディターで再試行を案内する", async () => {
  const run = vi.fn(async () => {
    throw Error("providers unavailable");
  });
  const { pane, button } = openEditor(() => true, run);
  fireEvent.click(button);
  expect(
    await screen.findByText("ファイル構造をもう一度開いてください。"),
  ).toBeDefined();
  expect(pane.getValue()).toBe("function original() {}\n");
  expect(pane.hasTextFocus()).toBe(true);
});

it("構造に対応しないファイルの操作欄にはファイル構造を表示しない", () => {
  render(<FileOutline language="plaintext" editorRef={{ current: null }} />);
  expect(screen.queryByRole("button", { name: "ファイル構造" })).toBeNull();
});

it("対応言語でもエディターで操作できないときは再試行を案内する", () => {
  render(<FileOutline language="javascript" editorRef={{ current: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "ファイル構造" }));
  expect(
    screen.getByText("ファイル構造をもう一度開いてください。"),
  ).toBeDefined();
});

it("定義一覧が開いている間に本文が変わると、本文へ戻して一覧の開き直しを案内する", async () => {
  const run = vi.fn(async () => {
    choice.focus();
  });
  const { pane, button } = openEditor(() => true, run);
  const choice = document.createElement("button");
  choice.textContent = "original";
  const widget: editor.IOverlayWidget = {
    getId: () => "test-outline",
    getDomNode: () => choice,
    getPosition: () => ({
      preference: editor.OverlayWidgetPositionPreference.TOP_RIGHT_CORNER,
    }),
  };
  pane.addOverlayWidget(widget);
  fireEvent.click(button);
  expect(document.activeElement).toBe(choice);
  expect(pane.hasWidgetFocus()).toBe(true);
  expect(pane.hasTextFocus()).toBe(false);

  act(() => pane.getModel()?.setValue("function updated() {}\n"));
  expect(pane.hasTextFocus()).toBe(true);
  expect(
    await screen.findByText(
      "本文が更新されました。ファイル構造を開き直してください。",
    ),
  ).toBeDefined();
});
