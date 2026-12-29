// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editor, Range, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor, type FileEditorProps } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

const source = "if (a) {\n  if (b) {\n    report();\n  }\n}\n";
const combined = "if ((a) && (b)) {\n  report();\n}\n";
const title = "入れ子の if をまとめる";
const previewTitle = "条件をまとめる差分";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue(undefined),
    on: () => () => {},
  });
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
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openFile(initial = source) {
  const save = vi.fn().mockResolvedValue(undefined);
  const props: FileEditorProps = {
    session: "reports",
    path: "reports.ts",
    after: initial,
    onSave: save,
    openLocation: async () => false,
    structureTreeOpen: false,
    setStructureTreeOpen: () => {},
  };
  function view(overrides: Partial<FileEditorProps> = {}) {
    return (
      <SnippetLibrary>
        <FileEditor {...props} {...overrides} />
      </SnippetLibrary>
    );
  }
  const { rerender } = render(view());
  await screen.findByText("保存済み");
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!pane || !model) throw Error("エディターを開けませんでした。");
  act(() => pane.setSelection(model.getFullModelRange()));
  return {
    pane,
    model,
    save,
    update: (overrides: Partial<FileEditorProps>) => rerender(view(overrides)),
  };
}

function openAction() {
  fireEvent.click(screen.getByRole("button", { name: title }));
}

async function applyButton() {
  const preview = await screen.findByRole("dialog", { name: previewTitle });
  const button = within(preview).getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

it("適用はプレビューで確認した内容だけを下書きに反映する", async () => {
  const { model, save } = await openFile();
  openAction();
  expect(model.getValue()).toBe(source);
  fireEvent.click(await applyButton());
  expect(model.getValue()).toBe(combined);
  expect(screen.queryByRole("dialog", { name: previewTitle })).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("差分を開いてから本文を編集して元と同じ文字列に戻しても古い差分を適用できない", async () => {
  const { model, pane, save } = await openFile();
  openAction();
  const apply = await applyButton();
  act(() => {
    model.applyEdits([{ range: new Range(1, 5, 1, 6), text: "x" }]);
    model.applyEdits([{ range: new Range(1, 5, 1, 6), text: "a" }]);
    pane.setSelection(model.getFullModelRange());
  });
  fireEvent.click(apply);

  expect(
    within(screen.getByRole("dialog", { name: title })).getByRole("alert")
      .textContent,
  ).toContain("本文または選択範囲が変わりました");
  expect(model.getValue()).toBe(source);
  expect(save).not.toHaveBeenCalled();
});

it("本文が同じでも選択範囲が変わると差分を適用できない", async () => {
  const { model, pane, save } = await openFile();
  openAction();
  const apply = await applyButton();
  act(() => pane.setSelection(new Selection(1, 1, 1, 3)));
  fireEvent.click(apply);

  expect(
    within(screen.getByRole("dialog", { name: title })).getByRole("alert")
      .textContent,
  ).toContain("本文または選択範囲が変わりました");
  expect(model.getValue()).toBe(source);
  expect(save).not.toHaveBeenCalled();
});

it("別のセッションで同じファイルを開くと元の差分を破棄する", async () => {
  const { model, save, update } = await openFile();
  openAction();
  await applyButton();
  update({ session: "other" });

  expect(screen.queryByRole("dialog", { name: previewTitle })).toBeNull();
  const [pane] = editor.getEditors();
  expect(pane.getModel()?.getValue()).toBe(source);
  expect(model.isDisposed()).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

it("複数箇所を選択した場合は下書きを変えずに選び直せる", async () => {
  const { model, pane, save } = await openFile();
  act(() =>
    pane.setSelections([new Selection(1, 1, 1, 3), new Selection(3, 5, 3, 6)]),
  );
  openAction();
  expect(
    within(screen.getByRole("dialog", { name: title })).getByRole("alert")
      .textContent,
  ).toContain("先頭から閉じ波括弧まで");
  expect(model.getValue()).toBe(source);
  expect(save).not.toHaveBeenCalled();
});

it.each([
  ["if (a) {}\n", "先頭から閉じ波括弧まで"],
  ["function {\n", "構文を解析できません"],
  ["if (a) { /* capture */ if (b) {} }\n", "コメントが消えるか"],
  [source + "//" + " ".repeat(131_072), "131,072 UTF-16"],
])(
  "変換を拒否した理由を示して編集中の本文を保つ %#",
  async (initial, error) => {
    const { model, save } = await openFile(initial);
    openAction();
    const dialog = await screen.findByRole("dialog", { name: title });
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      error,
    );
    expect(model.getValue()).toBe(initial);
    expect(save).not.toHaveBeenCalled();
  },
);

it("解析待ちの取り消し後に差分を開かず、エディターへ戻る", async () => {
  const { model, pane } = await openFile();
  const input = pane.getDomNode()?.querySelector("textarea");
  if (!input) throw Error("Monaco の入力欄がありません。");
  openAction();
  const loading = screen.getByRole("dialog", { name: title });
  fireEvent.click(within(loading).getByRole("button", { name: "キャンセル" }));
  await act(async () => vi.dynamicImportSettled());

  expect(screen.queryByRole("dialog", { name: previewTitle })).toBeNull();
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(model.getValue()).toBe(source);
});

it("解析待ちに本文が変わると差分を開かずに選び直す方法を表示する", async () => {
  const { model } = await openFile();
  openAction();
  act(() => model.applyEdits([{ range: new Range(1, 5, 1, 6), text: "x" }]));
  const dialog = screen.getByRole("dialog", { name: title });
  expect((await within(dialog).findByRole("alert")).textContent).toContain(
    "選び直してください",
  );
  expect(screen.queryByRole("dialog", { name: previewTitle })).toBeNull();
  expect(model.getValue()).toBe("if (x) {" + source.slice("if (a) {".length));
});

it("本文の IME 変換を途中で閉じず、確定後に差分を開ける", async () => {
  const { pane, model } = await openFile();
  const input = pane.getDomNode()?.querySelector("textarea");
  if (!input) throw Error("Monaco の入力欄がありません。");
  act(() => pane.focus());
  fireEvent.compositionStart(input);
  const action = screen.getByRole("button", { name: title });
  expect(fireEvent.pointerDown(action)).toBe(false);
  expect(document.activeElement).toBe(input);
  fireEvent.click(action);
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(model.getValue()).toBe(source);

  fireEvent.compositionEnd(input);
  expect(fireEvent.pointerDown(action)).toBe(true);
  fireEvent.click(action);
  expect(
    await screen.findByRole("dialog", { name: previewTitle }),
  ).toBeDefined();
});

it("解析を読み込めない場合は本文を保ち、再試行で差分を開ける", async () => {
  const { model } = await openFile();
  vi.doMock("./joinIfText.ts", () => {
    throw Error("試験用のモジュール読み込みエラー");
  });
  try {
    openAction();
    const dialog = screen.getByRole("dialog", { name: title });
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "解析を読み込めませんでした",
    );
    expect(model.getValue()).toBe(source);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "エディターに戻る" }),
    );
  } finally {
    vi.doUnmock("./joinIfText.ts");
  }
  openAction();
  expect(
    await screen.findByRole("dialog", { name: previewTitle }),
  ).toBeDefined();
});
