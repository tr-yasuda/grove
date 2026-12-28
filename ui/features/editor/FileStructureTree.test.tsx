// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { FileStructureTree } from "./FileStructureTree.tsx";
import { parseStructureTree } from "./structureTree.ts";
import { useStructureTree } from "./useStructureTree.ts";

vi.mock("./useStructureTree.ts", () => ({ useStructureTree: vi.fn() }));

const declarations = parseStructureTree(
  {
    text: "example",
    kind: "script",
    spans: [{ start: 0, length: 30 }],
    childItems: [
      {
        text: "Receipt",
        kind: "class",
        spans: [{ start: 0, length: 15 }],
        nameSpan: { start: 0, length: 7 },
        childItems: [
          {
            text: "明細",
            kind: "method",
            spans: [{ start: 8, length: 3 }],
            nameSpan: { start: 8, length: 2 },
          },
        ],
      },
      {
        text: "Order",
        kind: "class",
        spans: [{ start: 15, length: 15 }],
      },
    ],
  },
  30,
);

function ready(
  model: editor.ITextModel,
  symbols = declarations,
  cursorPath: typeof declarations = [],
) {
  return {
    state: {
      status: "ready" as const,
      symbols,
      model,
      version: model.getVersionId(),
      jsxLimited: false,
    },
    cursorPath,
  };
}

function openEditor(model: editor.ITextModel) {
  const host = document.createElement("div");
  document.body.append(host);
  return editor.create(host, { model, minimap: { enabled: false } });
}

beforeEach(() => {
  stubMonacoEnvironment();
  vi.mocked(useStructureTree).mockReturnValue(
    ready(editor.createModel("Receipt\n明細(){}\nOrder extends B")),
  );
});

afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) {
    const host = pane.getContainerDomNode();
    pane.dispose();
    host.remove();
  }
  for (const model of editor.getModels()) model.dispose();
  vi.mocked(useStructureTree).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("変換中は絞り込みとEscapeを保留し、確定後は一致する親子を表示する", () => {
  const close = vi.fn();
  render(
    <FileStructureTree
      id="test-structure-tree"
      editorRef={{ current: null }}
      triggerRef={{ current: null }}
      openDefinition={() => {}}
      close={close}
    />,
  );
  const filter = screen.getByRole("searchbox", { name: "名前で絞り込む" });
  const tree = within(screen.getByRole("tree", { name: "構造ツリー" }));
  fireEvent.compositionStart(filter);
  fireEvent.change(filter, { target: { value: "m" } });
  fireEvent.keyDown(filter, { key: "Escape", keyCode: 229 });
  expect(tree.getByRole("treeitem", { name: "Order" })).toBeDefined();
  expect(close).not.toHaveBeenCalled();
  fireEvent.change(filter, { target: { value: "明細" } });
  fireEvent.compositionEnd(filter);
  expect(tree.queryByRole("treeitem", { name: "Order" })).toBeNull();
  expect(tree.getAllByRole("treeitem").map((row) => row.textContent)).toEqual([
    "Receipt",
    "明細",
  ]);
  fireEvent.keyDown(filter, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
});

it("左右キーで折りたたみ、検索すると一致する子を開く", () => {
  render(
    <FileStructureTree
      id="test-structure-tree"
      editorRef={{ current: null }}
      triggerRef={{ current: null }}
      openDefinition={() => {}}
      close={() => {}}
    />,
  );
  const tree = screen.getByRole("tree", { name: "構造ツリー" });
  const receipt = within(tree).getByRole("treeitem", { name: "Receipt" });
  const filter = screen.getByRole("searchbox", { name: "名前で絞り込む" });
  fireEvent.keyDown(tree, { key: "Home" });
  fireEvent.keyDown(tree, { key: "ArrowLeft" });
  expect(receipt.getAttribute("aria-expanded")).toBe("false");
  expect(within(tree).queryByRole("treeitem", { name: "明細" })).toBeNull();
  fireEvent.change(filter, { target: { value: "明細" } });
  expect(receipt.getAttribute("aria-expanded")).toBe("true");
  expect(within(tree).getByRole("treeitem", { name: "明細" })).toBeDefined();
  fireEvent.change(filter, { target: { value: "" } });
  expect(receipt.getAttribute("aria-expanded")).toBe("false");
});

it("フィルターの下キーでツリーへ移り、キーボードで選んだ宣言名に移動する", () => {
  const model = editor.createModel("Receipt\n明細(){}\nOrder extends B");
  vi.mocked(useStructureTree).mockReturnValue(ready(model));
  const pane = openEditor(model);
  const openDefinition = vi.fn();
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();

  const view = render(
    <FileStructureTree
      id="test-structure-tree"
      editorRef={{ current: pane }}
      triggerRef={{ current: trigger }}
      openDefinition={openDefinition}
      close={() => {}}
    />,
  );
  trigger.remove();
  const filter = screen.getByRole("searchbox", { name: "名前で絞り込む" });
  const tree = screen.getByRole("tree", { name: "構造ツリー" });
  expect(document.activeElement).toBe(filter);
  fireEvent.keyDown(filter, { key: "ArrowDown" });
  expect(document.activeElement).toBe(tree);

  function activeName() {
    return document.getElementById(
      tree.getAttribute("aria-activedescendant") ?? "",
    )?.textContent;
  }

  fireEvent.keyDown(tree, { key: "End" });
  expect(activeName()).toBe("Order");
  fireEvent.keyDown(tree, { key: "ArrowUp" });
  expect(activeName()).toBe("明細");
  fireEvent.keyDown(tree, { key: "ArrowLeft" });
  expect(activeName()).toBe("Receipt");
  fireEvent.keyDown(tree, { key: "ArrowLeft" });
  expect(within(tree).queryByRole("treeitem", { name: "明細" })).toBeNull();
  fireEvent.keyDown(tree, { key: "ArrowRight" });
  expect(activeName()).toBe("Receipt");
  fireEvent.keyDown(tree, { key: "ArrowRight" });
  expect(activeName()).toBe("明細");
  fireEvent.keyDown(tree, { key: "Enter", ctrlKey: true });
  expect(openDefinition).not.toHaveBeenCalled();
  fireEvent.keyDown(tree, { key: "Enter" });
  expect(openDefinition).toHaveBeenCalledExactlyOnceWith(
    { lineNumber: 2, column: 1 },
    2,
  );
  expect(tree.isConnected).toBe(true);

  fireEvent.keyDown(tree, { key: "ArrowDown" });
  expect(activeName()).toBe("Order");
  fireEvent.click(within(tree).getByRole("treeitem", { name: "Order" }));
  expect(openDefinition).toHaveBeenLastCalledWith(
    { lineNumber: 3, column: 1 },
    0,
  );

  model.setValue("const replacement = 2;");
  openDefinition.mockClear();
  fireEvent.keyDown(tree, { key: "Enter" });
  expect(openDefinition).not.toHaveBeenCalled();

  view.unmount();
  expect(pane.hasTextFocus()).toBe(true);
});

it("同じクラスにある同名の宣言を行・列とアクセサーで見分け、折りたたむと親を強調する", () => {
  const content =
    "class Bill {\n  static get total() {}\n  set total(value) {}\n  total() {}\n}\n";
  const model = editor.createModel(content);
  const symbols = parseStructureTree(
    {
      text: "invoice",
      kind: "script",
      spans: [{ start: 0, length: content.length }],
      childItems: [
        {
          text: "Bill",
          kind: "class",
          spans: [{ start: 0, length: content.length }],
          childItems: [
            {
              text: "total",
              kind: "getter",
              kindModifiers: "static",
              spans: [{ start: 13, length: 23 }],
              nameSpan: { start: 26, length: 5 },
            },
            {
              text: "total",
              kind: "setter",
              spans: [{ start: 37, length: 21 }],
              nameSpan: { start: 43, length: 5 },
            },
            {
              text: "total",
              kind: "method",
              spans: [{ start: 59, length: 12 }],
              nameSpan: { start: 61, length: 5 },
            },
          ],
        },
      ],
    },
    content.length,
  );
  const [bill] = symbols;
  vi.mocked(useStructureTree).mockReturnValue(
    ready(model, symbols, [bill, bill.children[0]]),
  );
  const openDefinition = vi.fn();
  const pane = openEditor(model);
  const view = render(
    <FileStructureTree
      id="test-structure-tree"
      editorRef={{ current: pane }}
      triggerRef={{ current: null }}
      openDefinition={openDefinition}
      close={() => {}}
    />,
  );
  const parent = screen.getByRole("treeitem", { name: "Bill" });
  const getter = screen.getByRole("treeitem", {
    name: "total static get · 2:14",
  });
  expect(
    screen.getByRole("treeitem", { name: "total set · 3:7" }),
  ).toBeDefined();
  expect(screen.getByRole("treeitem", { name: "total 4:3" })).toBeDefined();
  expect(getter.getAttribute("aria-current")).toBe("location");
  expect(parent.getAttribute("aria-current")).toBeNull();
  const disclosure = parent.querySelector("[data-structure-disclosure]");
  if (!disclosure) throw Error("子の宣言の表示切り替えが見つかりません。");
  fireEvent.click(disclosure);
  expect(parent.getAttribute("aria-current")).toBe("location");
  expect(screen.queryByRole("treeitem", { name: /total/ })).toBeNull();
  expect(openDefinition).not.toHaveBeenCalled();

  render(<button type="button">別の操作</button>);
  const nextAction = screen.getByRole("button", { name: "別の操作" });
  nextAction.focus();
  const focusEditor = vi.fn();
  const focusSubscription = pane.onDidFocusEditorText(focusEditor);
  view.unmount();
  focusSubscription.dispose();
  expect(document.activeElement).toBe(nextAction);
  expect(focusEditor).not.toHaveBeenCalled();
});

it("構造を取得できなかったときは再試行し、絞り込みから操作を再開できる", () => {
  const model = editor.createModel("Receipt\n明細(){}\nOrder extends B");
  vi.mocked(useStructureTree).mockImplementation((_ref, retry) =>
    retry ? ready(model) : { state: { status: "failed" }, cursorPath: [] },
  );
  const view = render(
    <FileStructureTree
      id="test-structure-tree"
      editorRef={{ current: null }}
      triggerRef={{ current: null }}
      openDefinition={() => {}}
      close={() => {}}
    />,
  );
  expect(screen.getByText("構造を取得できません。")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  const filter = screen.getByRole("searchbox", { name: "名前で絞り込む" });
  expect(document.activeElement).toBe(filter);
  expect(screen.getByRole("treeitem", { name: "Order" })).toBeDefined();
  fireEvent.change(filter, { target: { value: "unknown" } });
  expect(screen.getByText("一致する項目がありません。")).toBeDefined();
  const tree = screen.getByRole("tree", { name: "構造ツリー" });
  expect(tree.tabIndex).toBe(-1);
  fireEvent.keyDown(filter, { key: "ArrowDown" });
  expect(document.activeElement).toBe(filter);
  view.unmount();
});

it("JSX が表示上限を超えたことを知らせ、残った宣言へ移動できる", () => {
  const model = editor.createModel("Receipt\n明細(){}\nOrder extends B");
  const snapshot = ready(model);
  snapshot.state.jsxLimited = true;
  vi.mocked(useStructureTree).mockReturnValue(snapshot);
  const pane = openEditor(model);
  const openDefinition = vi.fn();
  render(
    <FileStructureTree
      id="test-structure-tree"
      editorRef={{ current: pane }}
      triggerRef={{ current: null }}
      openDefinition={openDefinition}
      close={() => {}}
    />,
  );
  expect(screen.getByRole("status").textContent).toBe(
    "JSX の構造が表示上限を超えました。",
  );
  fireEvent.click(screen.getByRole("treeitem", { name: "Order" }));
  expect(openDefinition).toHaveBeenCalledExactlyOnceWith(
    { lineNumber: 3, column: 1 },
    0,
  );
});
