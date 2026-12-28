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
import { FileEditor } from "../editor/FileEditor.tsx";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNovrEYAAPgAf9DKU+sAAAAAElFTkSuQmCC";

beforeEach(() => {
  stubMonacoEnvironment();
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({}),
    on: () => () => {},
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function notebook(cells: unknown[], nbformat = 4) {
  return JSON.stringify({ nbformat, nbformat_minor: 4, cells });
}

function code(source: unknown, ...outputs: unknown[]) {
  return { cell_type: "code", source, outputs };
}

async function openNotebook(source: string) {
  render(
    <FileEditor
      session="notebook"
      path="sales.IPYNB"
      after={source}
      openLocation={async () => false}
      structureTreeOpen={false}
      setStructureTreeOpen={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "ノートブックを表示" }));
  const region = await screen.findByRole("region", { name: "ノートブック" });
  const pane = editor.getEditors()[0];
  return { region, panel: within(region), pane };
}

it("エディターと同じ版を表示し、本文が変わると前の出力を隠す", async () => {
  const { region, panel, pane } = await openNotebook(
    notebook([
      code('print("first")', {
        output_type: "stream",
        name: "stdout",
        text: "recorded first",
      }),
    ]),
  );
  expect(panel.getByText('print("first")')).toBeTruthy();
  expect(panel.getByText("recorded first")).toBeTruthy();
  expect(document.activeElement).toBe(region);
  act(() => pane.setValue(notebook([code('print("second")')])));
  expect(panel.queryByText("recorded first")).toBeNull();
  expect(panel.getByRole("status").textContent).toContain(
    "本文が更新されました",
  );
  fireEvent.click(panel.getByRole("button", { name: "表示を更新" }));
  expect(panel.getByText('print("second")')).toBeTruthy();
  fireEvent.keyDown(region, { key: "Escape", isComposing: true });
  expect(region.isConnected).toBe(true);
  fireEvent.keyDown(region, { key: "Escape" });
  expect(region.isConnected).toBe(false);
  expect(pane.hasTextFocus()).toBe(true);
});

it("空、壊れた入力、未対応の版、本文が上限を超える場合を区別する", async () => {
  const { panel, pane } = await openNotebook(notebook([]));
  expect(panel.getByText("セルがありません。")).toBeTruthy();
  const refresh = panel.getByRole("button", { name: "表示を更新" });
  for (const [source, expected] of [
    ["{", "ノートブックの JSON を読み取れません。"],
    [notebook([], 5), "この版のノートブック形式には対応していません。"],
    [" ".repeat(2_000_001), "本文が 200 万文字を超えています。"],
  ]) {
    act(() => pane.setValue(source));
    fireEvent.click(refresh);
    expect(panel.getByRole("status").textContent).toBe(expected);
  }
  fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("region", { name: "ノートブック" })).toBeNull();
});

it("HTML と SVG を解釈せず、不正な PNG とブラウザーのデコード失敗を表示する", async () => {
  const { region, panel } = await openNotebook(
    notebook([
      { cell_type: "future", source: "Unsupported" },
      { cell_type: "markdown", source: ["# Review", "\nNotes"] },
      { cell_type: "raw", source: "raw body" },
      code(
        42,
        {
          output_type: "display_data",
          data: { "image/png": png, "text/plain": "画像と同じ出力のテキスト" },
        },
        {
          output_type: "display_data",
          data: { "image/png": "a", "image/svg+xml": "<svg/>" },
        },
        {
          output_type: "display_data",
          data: { "text/html": '<a href="https://example.invalid">Link</a>' },
        },
        {
          output_type: "display_data",
          data: { "text/plain": "a".repeat(12_001) },
        },
      ),
    ]),
  );
  expect(panel.getByText("未対応の種類", { exact: false })).toBeTruthy();
  expect(panel.getByText("raw body")).toBeTruthy();
  expect(panel.getByText("セル 2 · Markdown")).toBeTruthy();
  expect(panel.getByText("セルの本文を読み取れません。")).toBeTruthy();
  expect(panel.getByText("未対応の出力です。")).toBeTruthy();
  expect(panel.getByText("出力の残りは省略しています。")).toBeTruthy();
  expect(region.querySelectorAll("a, svg")).toHaveLength(0);
  const image = panel.getByRole("img", { name: "記録された PNG 出力" });
  fireEvent.error(image);
  expect(panel.queryByRole("img")).toBeNull();
  expect(panel.getAllByText("PNG を表示できません。")).toHaveLength(2);
  expect(panel.getByText("画像と同じ出力のテキスト")).toBeTruthy();
});

it("収まらないセル・ソース・出力を省略した位置に案内を表示する", async () => {
  const outputs = Array.from({ length: 201 }, () => ({
    output_type: "stream",
    name: "stdout",
    text: "recorded",
  }));
  const otherCells = Array.from({ length: 200 }, () => code(""));
  const { panel } = await openNotebook(
    notebook([code("x".repeat(12_001), ...outputs), ...otherCells]),
  );
  expect(panel.getByText("本文の残りは省略しています。")).toBeTruthy();
  expect(panel.getByText("出力の件数上限に達しました。")).toBeTruthy();
  expect(panel.getByText("セルの件数上限に達しました。")).toBeTruthy();
});

it("編集中のモデルが外れたら更新を止め、再接続後に新しい内容を読む", async () => {
  const { panel, pane } = await openNotebook(notebook([code("before")]));
  const refresh = panel.getByRole("button", { name: "表示を更新" });
  const original = pane.getModel();
  act(() => pane.setModel(null));
  fireEvent.click(refresh);
  expect(panel.queryByText("before")).toBeNull();
  expect(panel.getByRole("status").textContent).toBe(
    "エディターの本文を読み取れません。",
  );
  act(() => {
    pane.setModel(original);
    pane.setValue(notebook([code("after")]));
  });
  fireEvent.click(refresh);
  expect(panel.getByText("after")).toBeTruthy();
});
