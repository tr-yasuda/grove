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
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import { playMacro } from "./editMacroPlayback.ts";
import { saveEditMacro } from "./editMacroStorage.ts";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({
  getDraft: vi.fn(),
  putDraft: vi.fn().mockResolvedValue(false),
}));

beforeEach(() => {
  stubMonacoEnvironment();
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({}),
    on: () => () => {},
  });
  vi.mocked(getDraft).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function file(path: string, after: string) {
  return (
    <SnippetLibrary>
      <FileEditor
        key={path}
        path={path}
        session="session"
        after={after}
        onSave={vi.fn().mockResolvedValue(undefined)}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>
  );
}

function pane() {
  const [active] = editor.getEditors();
  if (!active) throw Error("エディターを開けませんでした。");
  return active;
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

async function openMacros() {
  await waitFor(() =>
    expect(pane().getOption(editor.EditorOption.readOnly)).toBe(false),
  );
  click("編集マクロ");
}

function type(text: string) {
  act(() => pane().trigger("keyboard", "type", { text }));
}

function position(lineNumber: number, column: number) {
  act(() => pane().setPosition({ lineNumber, column }));
}

function saveMacro(name: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "マクロ名" }), {
    target: { value: name },
  });
  click("マクロを保存");
}

async function recordTwoMarks() {
  await openMacros();
  click("記録を開始");
  type("> ");
  position(2, 1);
  type("> ");
  click("記録を停止");
  saveMacro("2行に印を付ける");
}

it("名前を付けた編集マクロを別ファイルで再生し、一度のUndoで元に戻せる", async () => {
  const app = render(file("first.txt", "one\ntwo\n"));
  await recordTwoMarks();

  app.rerender(file("next.txt", "alpha\nbeta\ngamma\n"));
  await openMacros();
  position(2, 1);
  click("2行に印を付ける を再生");
  expect(pane().getValue()).toBe("alpha\n> beta\n> gamma\n");
  await act(async () => pane().trigger("keyboard", "undo", null));
  expect(pane().getValue()).toBe("alpha\nbeta\ngamma\n");
});

it("後半の編集先がないときは本文もUndo履歴も変えない", async () => {
  const app = render(file("first.txt", "one\ntwo\n"));
  await recordTwoMarks();
  app.rerender(file("next.txt", "only"));
  await openMacros();
  position(1, 5);
  type("!");
  const model = pane().getModel()!;
  const version = model.getVersionId();
  position(1, 1);
  click("2行に印を付ける を再生");
  expect(model.getValue()).toBe("only!");
  expect(model.getVersionId()).toBe(version);
  expect(
    within(screen.getByRole("region", { name: "編集マクロ" })).getByRole(
      "status",
    ).textContent,
  ).toContain("本文は変わっていません");
  await act(async () => pane().trigger("keyboard", "undo", null));
  expect(model.getValue()).toBe("only");
});

it("記録中にファイルを切り替えると編集は残り、記録は登録できない", async () => {
  const app = render(file("first.txt", "one\ntwo\n"));
  await openMacros();
  click("記録を開始");
  type("synthetic-private-prefix");
  expect(pane().getValue()).toBe("synthetic-private-prefixone\ntwo\n");
  expect(localStorage.getItem("grove.editor.editMacros")).toBeNull();
  app.rerender(file("next.txt", "other"));
  await openMacros();
  expect(screen.queryByRole("button", { name: "記録を停止" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "マクロ名" })).toBeNull();
  expect(pane().getValue()).toBe("other");
  expect(localStorage.getItem("grove.editor.editMacros")).toBeNull();
});

it("明示して削除したマクロは次にファイルを開いたときも表示しない", async () => {
  const app = render(file("first.txt", "one\ntwo\n"));
  await recordTwoMarks();
  click("2行に印を付ける を削除");
  click("マクロを削除");
  expect(
    screen.queryByRole("button", { name: "2行に印を付ける を再生" }),
  ).toBeNull();
  app.rerender(file("next.txt", "alpha\nbeta\ngamma\n"));
  await openMacros();
  expect(
    screen.queryByRole("button", { name: "2行に印を付ける を再生" }),
  ).toBeNull();
});

it("IME の変換途中の文字や取り消した変換を保存せず、確定した文字を再生する", async () => {
  const app = render(file("first.txt", "one\n"));
  await openMacros();
  click("記録を開始");
  const composition = (handler: string, payload?: unknown) =>
    act(() => pane().trigger("keyboard", handler, payload));
  composition("compositionStart");
  composition("compositionType", { text: "取り消し中" });
  composition("compositionType", { text: "", replacePrevCharCnt: 5 });
  composition("compositionEnd");
  composition("compositionStart");
  composition("compositionType", { text: "こうほ" });
  composition("compositionType", { text: "確定", replacePrevCharCnt: 3 });
  composition("compositionEnd");
  expect(pane().getValue()).toBe("確定one\n");
  click("記録を停止");
  saveMacro("確定文字");
  const stored = localStorage.getItem("grove.editor.editMacros");
  expect(stored).toContain("確定");
  expect(stored).not.toContain("こうほ");
  expect(stored).not.toContain("取り消し中");
  app.rerender(file("next.txt", "other"));
  await openMacros();
  click("確定文字 を再生");
  expect(pane().getValue()).toBe("確定other");
});

it("挿入した文字への追記と元の文字の削除をまとめて再生する", async () => {
  const app = render(file("first.txt", "sensitive-fixture\n"));
  await openMacros();
  click("記録を開始");
  act(() => pane().trigger("keyboard", "paste", { text: "abc" }));
  position(1, 2);
  type("_");
  act(() => {
    pane().setSelection(new Selection(1, 5, 1, 22));
    pane().trigger("keyboard", "deleteLeft", undefined);
  });
  expect(pane().getValue()).toBe("a_bc\n");
  click("記録を停止");
  saveMacro("挿入と削除");
  expect(localStorage.getItem("grove.editor.editMacros")).not.toContain(
    "sensitive-fixture",
  );

  app.rerender(file("next.txt", "different-example\r\nsecond\r\n"));
  await openMacros();
  click("挿入と削除 を再生");
  expect(pane().getValue()).toBe("a_bc\r\nsecond\r\n");
  await act(async () => pane().trigger("keyboard", "undo", null));
  expect(pane().getValue()).toBe("different-example\r\nsecond\r\n");
});

it("Undo を記録しない場合と、明示的に記録を破棄する場合は登録を作らない", async () => {
  render(file("first.txt", "one"));
  await openMacros();
  click("記録を開始");
  type("x");
  await act(async () => pane().trigger("keyboard", "undo", null));
  expect(screen.queryByRole("button", { name: "記録を停止" })).toBeNull();
  expect(pane().getValue()).toBe("one");
  click("記録を開始");
  type("y");
  click("記録を破棄");
  expect(pane().getValue()).toBe("yone");
  expect(localStorage.getItem("grove.editor.editMacros")).toBeNull();
});

it("書き込めなかったマクロの名前と記録を持ったまま再試行できる", async () => {
  render(file("first.txt", "one"));
  await openMacros();
  click("記録を開始");
  type("> ");
  click("記録を停止");
  const setItem = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
  saveMacro("復元できる記録");
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "マクロ名" }).value,
  ).toBe("復元できる記録");
  expect(
    screen.getByText("マクロを保存できませんでした。記録を保持しています。"),
  ).toBeDefined();
  setItem.mockRestore();
  click("マクロを保存");
  expect(
    screen.getByRole("button", { name: "復元できる記録 を再生" }),
  ).toBeDefined();
});

it("マクロを再生できるのは範囲選択を解除した一つのカーソルから", async () => {
  const app = render(file("first.txt", "one\ntwo\n"));
  await recordTwoMarks();
  app.rerender(file("next.txt", "alpha\nbeta\ngamma\n"));
  await openMacros();
  act(() => pane().setSelection(new Selection(2, 1, 2, 3)));
  click("2行に印を付ける を再生");
  expect(pane().getValue()).toBe("alpha\nbeta\ngamma\n");
  expect(
    screen.getByText("変換を確定し、カーソルを一つ置いてください。"),
  ).toBeDefined();
  position(2, 1);
  click("2行に印を付ける を再生");
  expect(pane().getValue()).toBe("alpha\n> beta\n> gamma\n");
});

it("IME で周囲と同じ文字を確定しても実際に編集した位置に再生する", async () => {
  const app = render(file("first.txt", "ああ\r\nああ\r\n"));
  await openMacros();
  position(2, 1);
  click("記録を開始");
  act(() => {
    pane().trigger("keyboard", "compositionStart", undefined);
    pane().trigger("keyboard", "compositionType", { text: "あ" });
    pane().trigger("keyboard", "compositionEnd", undefined);
  });
  expect(pane().getValue()).toBe("ああ\r\nあああ\r\n");
  click("記録を停止");
  saveMacro("同じ文字を追加");
  app.rerender(file("next.txt", "first\r\nab\r\n"));
  await openMacros();
  position(2, 1);
  click("同じ文字を追加 を再生");
  expect(pane().getValue()).toBe("first\r\nあab\r\n");
});

it("本文エディター以外からの置き換えが途中で起きると記録を破棄する", async () => {
  render(file("first.txt", "one"));
  await openMacros();
  click("記録を開始");
  type("x");
  act(() => {
    screen.getByRole("button", { name: "編集マクロ" }).focus();
    const active = pane();
    const range = active.getModel()!.getFullModelRange();
    active.executeEdits("fileHistory", [{ range, text: "private-fixture" }]);
  });
  expect(pane().getValue()).toBe("private-fixture");
  expect(screen.queryByRole("button", { name: "記録を停止" })).toBeNull();
  expect(localStorage.getItem("grove.editor.editMacros")).toBeNull();
});

it("再生の結果が同じ本文なら以前の編集を一度のUndoで戻せる", async () => {
  const app = render(file("first.txt", "one"));
  await openMacros();
  click("記録を開始");
  type("x");
  act(() => pane().trigger("keyboard", "deleteLeft", undefined));
  expect(pane().getValue()).toBe("one");
  click("記録を停止");
  saveMacro("書いて消す");
  app.rerender(file("next.txt", "other"));
  await openMacros();
  type("z");
  click("書いて消す を再生");
  expect(pane().getValue()).toBe("zother");
  await act(async () => pane().trigger("keyboard", "undo", null));
  expect(pane().getValue()).toBe("other");
});

it("一度の編集手順に同じ列の挿入と置換があれば順番どおりに再生する", async () => {
  render(file("first.txt", "cd"));
  await openMacros();
  const start = { lineDelta: 0, column: 0 };
  const end = { lineDelta: 0, column: 1 };
  act(() => {
    expect(
      playMacro(pane(), [
        [
          { start, end, text: "R" },
          { start, end: start, text: "i" },
        ],
      ]),
    ).toBe(true);
  });
  expect(pane().getValue()).toBe("iRd");
});

it("本文にフォーカスがあっても行移動を記録せず、元の移動をUndoできる", async () => {
  render(file("first.txt", "A\nB\n"));
  await openMacros();
  click("記録を開始");
  const active = pane();
  await act(async () =>
    active.getAction("editor.action.moveLinesDownAction")?.run(),
  );
  expect(active.getValue()).toBe("B\nA\n");
  expect(screen.queryByRole("button", { name: "記録を停止" })).toBeNull();
  expect(localStorage.getItem("grove.editor.editMacros")).toBeNull();
  await act(async () => active.trigger("keyboard", "undo", undefined));
  expect(active.getValue()).toBe("A\nB\n");
});

it("本文が選択されたままIME変換が始まると記録を中断する", async () => {
  render(file("first.txt", "B"));
  await openMacros();
  act(() => pane().setSelection(new Selection(1, 1, 1, 2)));
  click("記録を開始");
  const active = pane();
  act(() => {
    active.trigger("keyboard", "compositionStart", undefined);
    active.trigger("keyboard", "compositionType", { text: "(" });
    active.trigger("keyboard", "compositionEnd", undefined);
  });
  expect(screen.queryByRole("button", { name: "記録を停止" })).toBeNull();
  expect(localStorage.getItem("grove.editor.editMacros")).toBeNull();
});

it("登録数が上限のとき既存の名前を変えずに新しい記録を保存し直せる", async () => {
  const change = {
    start: { lineDelta: 0, column: 0 },
    end: { lineDelta: 0, column: 0 },
    text: "x",
  };
  for (let index = 0; index < 24; index++)
    saveEditMacro({ name: `印${index}`, steps: [[change]] });
  render(file("first.txt", "one"));
  await openMacros();
  click("記録を開始");
  type("> ");
  click("記録を停止");
  saveMacro("印0");
  expect(screen.getByText("同じ名前のマクロがあります。")).toBeDefined();
  saveMacro("新しい記録");
  expect(
    screen.getByText(
      "登録数が上限に達しました。既存のマクロを削除すると保存できます。",
    ),
  ).toBeDefined();
  click("印0 を削除");
  click("キャンセル");
  expect(screen.getByRole("button", { name: "印0 を再生" })).toBeDefined();
  click("印1 を削除");
  click("マクロを削除");
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "マクロ名" }).value,
  ).toBe("新しい記録");
  click("マクロを保存");
  expect(
    screen.getByRole("button", { name: "新しい記録 を再生" }),
  ).toBeDefined();
  expect(screen.queryByRole("button", { name: "印1 を再生" })).toBeNull();
});

it("保存庫の破損と削除時の保存エラーを画面で判別できる", async () => {
  const key = "grove.editor.editMacros";
  localStorage.setItem(key, "broken");
  render(file("first.txt", "one\ntwo"));
  await openMacros();
  expect(screen.getByText("マクロを読み込めませんでした。")).toBeDefined();
  expect(localStorage.getItem(key)).toBe("broken");

  click("編集マクロ");
  localStorage.removeItem(key);
  await recordTwoMarks();
  click("2行に印を付ける を削除");
  vi.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(() => {
    throw new DOMException("Unavailable", "SecurityError");
  });
  click("マクロを削除");
  expect(screen.getByText("マクロを削除できませんでした。")).toBeDefined();
  expect(localStorage.getItem(key)).toContain("2行に印を付ける");
});

it("IME 確定までは記録を開始・停止せず、空の記録に名前を求めない", async () => {
  render(file("first.txt", "one"));
  await openMacros();
  const composition = (handler: string) =>
    act(() => pane().trigger("keyboard", handler, undefined));
  composition("compositionStart");
  click("記録を開始");
  expect(screen.getByText("IME の変換を確定してください。")).toBeDefined();
  composition("compositionEnd");
  click("記録を開始");
  composition("compositionStart");
  click("記録を停止");
  expect(screen.getByText("IME の変換を確定してください。")).toBeDefined();
  composition("compositionEnd");
  click("記録を停止");
  expect(screen.getByText("記録する編集がありません。")).toBeDefined();
  expect(screen.queryByRole("textbox", { name: "マクロ名" })).toBeNull();
});

it("記録上限に達した場合は本文を残して記録を破棄し、パネルからEscで本文へ戻れる", async () => {
  render(file("first.txt", "one"));
  await openMacros();
  click("記録を開始");
  const pasted = "x".repeat(8_193);
  act(() => pane().trigger("keyboard", "paste", { text: pasted }));
  expect(pane().getValue()).toBe(pasted + "one");
  expect(
    screen.getByText(
      "記録が上限に達し、破棄されました。本文の編集は残っています。",
    ),
  ).toBeDefined();
  fireEvent.keyDown(screen.getByRole("button", { name: "記録を開始" }), {
    key: "Escape",
    isComposing: true,
  });
  expect(screen.getByRole("region", { name: "編集マクロ" })).toBeDefined();
  fireEvent.keyDown(screen.getByRole("button", { name: "記録を開始" }), {
    key: "Escape",
  });
  expect(screen.queryByRole("region", { name: "編集マクロ" })).toBeNull();
  expect(pane().hasTextFocus()).toBe(true);
});

it("再生先の改行コードを保って複数行の挿入を再生する", async () => {
  const app = render(file("first.txt", "one"));
  await openMacros();
  click("記録を開始");
  act(() => pane().trigger("keyboard", "paste", { text: "x\nnext " }));
  click("記録を停止");
  saveMacro("改行を追加");
  app.rerender(file("next.txt", "other\r\nlast\r\n"));
  await openMacros();
  click("改行を追加 を再生");
  expect(pane().getValue()).toBe("x\r\nnext other\r\nlast\r\n");
});

it("無効な列と重なる範囲を受け取っても再生先に変更を加えない", async () => {
  render(file("first.txt", "abcdef"));
  await openMacros();
  const change = (start: number, end: number) => ({
    start: { lineDelta: 0, column: start },
    end: { lineDelta: 0, column: end },
    text: "x",
  });
  const active = pane();
  act(() => {
    expect(playMacro(active, [[change(0, 9)]])).toBe(false);
    expect(playMacro(active, [[change(2, 0)]])).toBe(false);
    expect(playMacro(active, [[change(2, 4), change(0, 3)]])).toBe(false);
    active.updateOptions({ readOnly: true });
    expect(playMacro(active, [[change(0, 1)]])).toBe(false);
  });
  click("記録を開始");
  expect(screen.queryByRole("button", { name: "記録を停止" })).toBeNull();
  expect(active.getValue()).toBe("abcdef");
});

it("変換中の編集と離れた場所が書き換わった場合、その記録を破棄する", async () => {
  render(file("first.txt", "one\ntwo"));
  await openMacros();
  click("記録を開始");
  const active = pane();
  act(() => {
    active.trigger("keyboard", "compositionStart", undefined);
    active.trigger("keyboard", "compositionType", { text: "あ" });
    active.setPosition({ lineNumber: 2, column: 1 });
    active.trigger("keyboard", "compositionType", { text: "outside-" });
    active.trigger("keyboard", "compositionEnd", undefined);
  });
  expect(active.getValue()).toBe("あone\noutside-two");
  expect(screen.queryByRole("button", { name: "記録を停止" })).toBeNull();
  expect(localStorage.getItem("grove.editor.editMacros")).toBeNull();
});

it("エディターのモデルを交換した場合は元の記録を次の本文へ持ち越さない", async () => {
  render(file("first.txt", "one"));
  await openMacros();
  click("記録を開始");
  type("> ");
  const active = pane();
  const original = active.getModel();
  const next = editor.createModel("別のファイル");
  try {
    act(() => active.setModel(next));
    expect(screen.queryByRole("button", { name: "記録を停止" })).toBeNull();
    expect(active.getValue()).toBe("別のファイル");
    expect(original?.getValue()).toBe("> one");
    expect(localStorage.getItem("grove.editor.editMacros")).toBeNull();
  } finally {
    act(() => active.setModel(original));
    next.dispose();
  }
});
