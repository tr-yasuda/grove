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
    operation === "gitLineAuthors" ? { kind: "missing" } : undefined,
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

it("編集中の行から変更者を開くときは改行を揃え、閉じると同じカーソル位置へ戻る", async () => {
  const { pane, invoke } = await openEditor();
  const caret = new Selection(2, 2, 2, 2);
  act(() => pane.setSelection(caret));
  const host = pane.getDomNode();
  if (!host) throw Error("エディターがありません");
  host.dataset.editorComposing = "true";
  const trigger = screen.getByRole("button", { name: "行ごとの変更者" });
  fireEvent.click(trigger);
  expect(screen.queryByRole("dialog")).toBeNull();
  delete host.dataset.editorComposing;
  fireEvent.click(trigger);
  await screen.findByRole("dialog", { name: "行ごとの変更者" });
  expect(invoke).toHaveBeenCalledWith(
    "gitLineAuthors",
    "rates",
    "rates.txt",
    { source: "one\ntwo\nthree\n", tip: null, line: 2 },
    expect.any(String),
  );
  fireEvent.click(screen.getByText("閉じる", { selector: "button" }));
  expect(pane.getSelection()).toEqual(caret);
});
