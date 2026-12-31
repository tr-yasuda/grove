// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
vi.mock("./drafts.ts", () => ({
  getDraft: async () => undefined,
  putDraft: async () => false,
}));

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

async function openEditor() {
  stubMonacoEnvironment();
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
  const invoke = vi.fn(async (operation: string) =>
    operation === "gitSelectionHistory" ? { kind: "missing" } : undefined,
  );
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  render(
    <SnippetLibrary>
      <FileEditor
        session="rates"
        path="rates.txt"
        after={"one\r\ntwo\r\nthree\n"}
        onSave={async () => {}}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>,
  );
  await screen.findByText("保存済み");
  return { pane: editor.getEditors()[0], invoke };
}

it("逆方向の選択で末尾の第1列を除き、調査後も選択を維持する", async () => {
  const { pane, invoke } = await openEditor();
  const selection = new Selection(3, 1, 1, 2);
  act(() => pane.setSelection(selection));
  fireEvent.click(screen.getByRole("button", { name: "選択範囲の Git 履歴" }));
  await screen.findByRole("dialog", { name: "選択範囲の Git 履歴" });
  expect(invoke).toHaveBeenCalledWith(
    "gitSelectionHistory",
    "rates",
    "rates.txt",
    { source: "one\ntwo\nthree\n", start: 1, end: 2, tip: null },
    expect.any(String),
  );
  fireEvent.click(screen.getByText("閉じる", { selector: "button" }));
  expect(pane.getSelection()).toEqual(selection);
});
it("複数カーソルを一つの範囲に広げて照会しない", async () => {
  const { pane, invoke } = await openEditor();
  act(() =>
    pane.setSelections([new Selection(1, 1, 1, 1), new Selection(3, 1, 3, 1)]),
  );
  fireEvent.click(screen.getByRole("button", { name: "選択範囲の Git 履歴" }));
  expect(await screen.findByText(/選択範囲を一つに/)).toBeTruthy();
  expect(invoke.mock.calls.some(([op]) => op === "gitSelectionHistory")).toBe(
    false,
  );
});

it("変換中は開かず、選択のないカーソル行を右クリックメニューから調べる", async () => {
  const { pane, invoke } = await openEditor();
  const host = pane.getDomNode();
  if (!host) throw Error("エディターがありません");
  host.dataset.editorComposing = "true";
  fireEvent.click(screen.getByRole("button", { name: "選択範囲の Git 履歴" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  delete host.dataset.editorComposing;
  const action = pane.getAction("grove.git.selectionHistory");
  if (!action) throw Error("選択範囲の Git 履歴がありません");
  act(() => pane.setPosition({ lineNumber: 2, column: 2 }));
  await act(async () => {
    await action.run();
  });
  expect(invoke).toHaveBeenCalledWith(
    "gitSelectionHistory",
    "rates",
    "rates.txt",
    expect.objectContaining({ start: 2, end: 2 }),
    expect.any(String),
  );
});
