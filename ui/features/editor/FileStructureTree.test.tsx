// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileStructureTree } from "./FileStructureTree.tsx";
import { parseStructureTree } from "./structureTree.ts";

vi.mock("./useStructureTree.ts", () => ({
  useStructureTree: () => ({
    state: {
      status: "ready",
      symbols: parseStructureTree(
        {
          text: "example",
          kind: "script",
          spans: [{ start: 0, length: 30 }],
          childItems: [
            {
              text: "Receipt",
              kind: "class",
              spans: [{ start: 0, length: 15 }],
              childItems: [
                {
                  text: "明細",
                  kind: "method",
                  spans: [{ start: 8, length: 3 }],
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
      ),
    },
    cursorPath: [],
  }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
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
  const filter = screen.getByRole("searchbox", { name: "宣言名で絞り込む" });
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
  const filter = screen.getByRole("searchbox", { name: "宣言名で絞り込む" });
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
