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
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import {
  readScratchNote,
  readScratchSummaries,
  readScratchSummary,
} from "../scratch/storage.ts";
import { runIsolatedTextWorker } from "../../shared/isolatedTextWorker.ts";
import { FileScratchCalculation } from "./FileScratchCalculation.tsx";

vi.mock("../scratch/storage.ts", () => ({
  readScratchNote: vi.fn(),
  readScratchSummaries: vi.fn(),
  readScratchSummary: vi.fn(),
}));
vi.mock("../../shared/isolatedTextWorker.ts", () => ({
  runIsolatedTextWorker: vi.fn(),
}));

const saved = {
  id: "d6c1207f-4f8d-4c65-8a9f-2b6b2a68ccad",
  name: "Uppercase",
  language: "javascript",
  archived: false,
  revision: 1,
};
const original = "first red\nsecond red";
const title = "スクラッチで計算";
const selection = new Selection(1, 7, 1, 10);
const otherSelection = new Selection(2, 8, 2, 11);
const list = () => within(screen.getByRole("dialog", { name: title }));
const calculation = () =>
  list().getByRole<HTMLButtonElement>("button", { name: "計算する" });

beforeEach(() => {
  vi.resetAllMocks();
  stubMonacoEnvironment();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.mocked(readScratchSummaries).mockResolvedValue([saved]);
  vi.mocked(readScratchNote).mockResolvedValue({
    summary: saved,
    body: "function calculate(value) { return value.toUpperCase(); }",
  });
  vi.mocked(readScratchSummary).mockResolvedValue(saved);
  vi.mocked(runIsolatedTextWorker).mockResolvedValue("RED");
});

afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) pane.dispose();
  for (const model of editor.getModels()) model.dispose();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openEditor() {
  const model = editor.createModel(original, "plaintext");
  const host = document.createElement("div");
  const pane = editor.create(host, { model });
  const editorRef = { current: pane };
  pane.setSelection(selection);
  const view = (diskText: string, path = "input.txt", disabled = false) => (
    <FileScratchCalculation
      key={path}
      path={path}
      editorRef={editorRef}
      diskText={diskText}
      disabled={disabled}
    />
  );
  const { rerender } = render(view(original));
  return {
    model,
    pane,
    update: (diskText: string, path?: string, disabled?: boolean) =>
      rerender(view(diskText, path, disabled)),
  };
}

async function choose() {
  fireEvent.click(screen.getByRole("button", { name: title }));
  await list().findByRole("option", { name: saved.name });
  fireEvent.change(
    list().getByRole("combobox", { name: "JavaScript スクラッチ" }),
    {
      target: { value: saved.id },
    },
  );
}

test("実行まで本文を渡さず、確認した範囲にだけ結果を反映する", async () => {
  const { model } = openEditor();
  vi.mocked(readScratchSummaries).mockResolvedValue([
    { ...saved, id: "z", name: "Zebra" },
    saved,
    { ...saved, id: "a", name: "Alpha" },
    { ...saved, id: "archived", name: "アーカイブ済み", archived: true },
    { ...saved, id: "other", name: "別言語", language: "typescript" },
  ]);
  await choose();
  expect(
    list()
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["スクラッチを選択", "Alpha", saved.name, "Zebra"]);
  expect(readScratchNote).not.toHaveBeenCalled();
  expect(runIsolatedTextWorker).not.toHaveBeenCalled();
  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });
  expect(runIsolatedTextWorker).toHaveBeenCalledWith(
    expect.objectContaining({ input: { value: "red" }, validate: false }),
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(model.getValue()).toBe(original);
  fireEvent.click(list().getByRole("button", { name: "置き換える" }));
  await waitFor(() => expect(model.getValue()).toBe("first RED\nsecond red"));
});

test("カーソルだけでは開かず、独立した複数選択も計算に渡さない", () => {
  const { pane } = openEditor();
  const open = screen.getByRole("button", { name: title });
  act(() => pane.setPosition({ lineNumber: 1, column: 7 }));
  fireEvent.click(open);
  expect(
    screen.getByText("テキストを1か所選択してください。").getAttribute("role"),
  ).toBe("alert");
  act(() => pane.setSelections([selection, otherSelection]));
  fireEvent.click(open);
  expect(
    screen.getByText("テキストを1か所選択してください。").getAttribute("role"),
  ).toBe("alert");
  expect(readScratchSummaries).not.toHaveBeenCalled();
});

test("保存版の照合後にダイアログが閉じると、次の描画を待たずにエディターへ戻る", async () => {
  const { model, pane } = openEditor();
  await choose();
  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });

  const dialog = screen.getByRole<HTMLDialogElement>("dialog", { name: title });
  const focus = vi.spyOn(pane, "focus").mockImplementation(() => {
    expect(dialog.open).toBe(false);
  });
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
  const revision = deferred<typeof saved>();
  vi.mocked(readScratchSummary).mockReturnValueOnce(revision.promise);
  fireEvent.click(list().getByRole("button", { name: "置き換える" }));
  await list().findByText("保存版を確認中…");
  expect(focus).not.toHaveBeenCalled();

  await act(async () => revision.resolve(saved));
  expect(dialog.open).toBe(false);
  expect(model.getValue()).toBe("first RED\nsecond red");
  expect(focus).toHaveBeenCalledOnce();
});

test("ファイルの IME 変換中は計算を開かず、計算後に変換を始めると結果を適用できない", async () => {
  const { model, pane } = openEditor();
  act(() => pane.trigger("keyboard", "compositionStart", undefined));
  fireEvent.click(screen.getByRole("button", { name: title }));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  act(() => pane.trigger("keyboard", "compositionEnd", undefined));
  await choose();
  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });

  act(() => pane.trigger("keyboard", "compositionStart", undefined));
  expect(list().getByRole("alert").textContent).toMatch(
    /本文または選択範囲が変わりました/,
  );
  expect(list().queryByRole("button", { name: "置き換える" })).toBeNull();
  expect(model.getValue()).toBe(original);
});

test("連動する定型コードの入力欄で値が異なる場合は、計算を開かず本文を保持する", () => {
  const { model, pane } = openEditor();
  act(() => {
    pane.createContextKey("inSnippetMode", true);
    pane.createContextKey("hasNextTabstop", true);
    model.setValue("first red\nsecond tan");
    pane.setSelections([selection, otherSelection]);
  });
  fireEvent.click(screen.getByRole("button", { name: title }));
  expect(
    screen
      .getByText(
        "連動する入力欄の値が異なります。同じ値にしてから計算してください。",
      )
      .getAttribute("role"),
  ).toBe("alert");
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(model.getValue()).toBe("first red\nsecond tan");
});

test("ファイルまたは選択を元に戻しても、計算中の結果を使えない", async () => {
  const { model, pane } = openEditor();
  const worker = deferred<string>();
  vi.mocked(runIsolatedTextWorker).mockReturnValueOnce(worker.promise);
  await choose();
  fireEvent.click(calculation());
  await waitFor(() => expect(runIsolatedTextWorker).toHaveBeenCalledOnce());
  act(() => {
    pane.setSelection(otherSelection);
    pane.setSelection(selection);
  });
  expect(list().getByRole("alert").textContent).toMatch(
    /選択範囲が変わりました/,
  );
  expect(vi.mocked(runIsolatedTextWorker).mock.calls[0][1].aborted).toBe(true);
  await act(async () => worker.resolve("old result"));
  expect(list().queryByRole("textbox", { name: "計算結果" })).toBeNull();
  expect(model.getValue()).toBe(original);
});

test("保存版を照合中に別ファイルを開くと、遅い照合から置換を行わない", async () => {
  const { model, update } = openEditor();
  await choose();
  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });
  const revision = deferred<typeof saved>();
  vi.mocked(readScratchSummary).mockReturnValueOnce(revision.promise);
  fireEvent.click(list().getByRole("button", { name: "置き換える" }));
  await list().findByText("保存版を確認中…");
  update(original, "second.txt");
  await act(async () => revision.resolve(saved));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(model.getValue()).toBe(original);
});

test("結果を確認した後にエディターの本文が変わると、同じ選択位置に書き戻さない", async () => {
  const { model, pane } = openEditor();
  await choose();
  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });
  act(() => {
    model.applyEdits([{ range: otherSelection, text: "changed" }]);
    pane.setSelection(selection);
  });
  expect(list().getByRole("alert").textContent).toMatch(
    /本文または選択範囲が変わりました/,
  );
  expect(list().queryByRole("button", { name: "置き換える" })).toBeNull();
  expect(model.getValue()).toBe("first red\nsecond changed");
});

test("保存版が変わった場合は計算前にも計算後にも古い版を使わない", async () => {
  openEditor();
  await choose();
  vi.mocked(readScratchNote).mockResolvedValueOnce({
    summary: { ...saved, revision: 2 },
    body: "",
  });
  fireEvent.click(calculation());
  await list().findByRole("alert");
  expect(list().getByRole("alert").textContent).toMatch(
    /スクラッチの保存版が変わりました/,
  );
  expect(runIsolatedTextWorker).not.toHaveBeenCalled();
  vi.mocked(readScratchSummary).mockResolvedValueOnce({
    ...saved,
    archived: true,
  });
  fireEvent.click(calculation());
  await list().findByRole("alert");
  expect(list().getByRole("alert").textContent).toMatch(
    /スクラッチの保存版が変わりました/,
  );
  expect(runIsolatedTextWorker).toHaveBeenCalledOnce();
  expect(list().queryByRole("button", { name: "置き換える" })).toBeNull();
});

test("一覧を開いた後に計算用のスクラッチがなくなると、選び直すように案内する", async () => {
  const { model } = openEditor();
  await choose();
  vi.mocked(readScratchNote).mockResolvedValueOnce(undefined);
  fireEvent.click(calculation());
  expect((await list().findByRole("alert")).textContent).toMatch(
    /一覧から選び直してください/,
  );
  expect(list().queryByRole("textbox", { name: "計算結果" })).toBeNull();
  expect(runIsolatedTextWorker).not.toHaveBeenCalled();
  expect(model.getValue()).toBe(original);
});

test("本文を取得中に計算を閉じると、遅れて届いた本文を実行しない", async () => {
  const { model } = openEditor();
  await choose();
  const body = deferred<Awaited<ReturnType<typeof readScratchNote>>>();
  vi.mocked(readScratchNote).mockReturnValueOnce(body.promise);
  fireEvent.click(calculation());
  expect(list().getByText("計算中…")).toBeTruthy();
  fireEvent(
    screen.getByRole("dialog", { name: title }),
    new Event("cancel", { cancelable: true }),
  );

  await choose();
  fireEvent.click(calculation());
  const result = await list().findByRole<HTMLTextAreaElement>("textbox", {
    name: "計算結果",
  });
  await act(async () => body.resolve({ summary: saved, body: "/* old */" }));
  expect(runIsolatedTextWorker).toHaveBeenCalledOnce();
  expect(result.value).toBe("RED");
  expect(model.getValue()).toBe(original);
});

test("スクラッチを読み込めない場合に保存済みの本文を変更しない", async () => {
  const { model } = openEditor();
  vi.mocked(readScratchSummaries).mockRejectedValueOnce(
    Error("private fixture"),
  );
  fireEvent.click(screen.getByRole("button", { name: title }));
  expect((await list().findByRole("alert")).textContent).toBe(
    "スクラッチを読み込めませんでした。",
  );
  expect(calculation().disabled).toBe(true);
  expect(model.getValue()).toBe(original);
});

test.each([
  { condition: "保存版が更新された", summary: { ...saved, revision: 2 } },
  { condition: "保存版が見つからない", summary: undefined },
])(
  "置換時に$condition場合は、結果を捨てて本文を保持する",
  async ({ summary }) => {
    const { model } = openEditor();
    await choose();
    fireEvent.click(calculation());
    await list().findByRole("textbox", { name: "計算結果" });
    vi.mocked(readScratchSummary).mockResolvedValueOnce(summary);
    fireEvent.click(list().getByRole("button", { name: "置き換える" }));
    const error = await list().findByRole("alert");
    expect(error.textContent).toMatch(/スクラッチの保存版が変わりました/);
    expect(model.getValue()).toBe(original);
    expect(list().queryByRole("textbox", { name: "計算結果" })).toBeNull();
  },
);

test("エディターが置換を受け付けなければ、本文を保持して計算からやり直せる", async () => {
  const { model, pane } = openEditor();
  vi.spyOn(pane, "executeEdits").mockReturnValueOnce(false);
  await choose();
  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });
  fireEvent.click(list().getByRole("button", { name: "置き換える" }));
  expect((await list().findByRole("alert")).textContent).toMatch(
    /結果を置き換えられませんでした。選択範囲を確認してください/,
  );
  expect(model.getValue()).toBe(original);
  expect(list().queryByRole("textbox", { name: "計算結果" })).toBeNull();
  expect(list().queryByRole("button", { name: "置き換える" })).toBeNull();

  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });
  expect(list().queryByRole("alert")).toBeNull();
  fireEvent.click(list().getByRole("button", { name: "置き換える" }));
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    expect(model.getValue()).toBe("first RED\nsecond red");
  });

  await act(async () => pane.trigger("keyboard", "undo", null));
  expect(model.getValue()).toBe(original);
});

test("同じ値の結果は本文を変更しない", async () => {
  const { model } = openEditor();
  vi.mocked(runIsolatedTextWorker).mockResolvedValueOnce("red");
  await choose();
  fireEvent.click(calculation());
  await list().findByText("元の値と同じです。");
  expect(
    list().getByRole<HTMLButtonElement>("button", { name: "置き換える" })
      .disabled,
  ).toBe(true);
  expect(model.getValue()).toBe(original);
});

test("保存済み JavaScript スクラッチが無い場合は保存の操作を案内する", async () => {
  openEditor();
  vi.mocked(readScratchSummaries).mockResolvedValueOnce([]);
  fireEvent.click(screen.getByRole("button", { name: title }));
  await list().findByText(/calculate\(value\) を定義して保存/);
  expect(calculation().disabled).toBe(true);
});

test("別の画面やファイルの変更後にエディターが再読込されると、確認済み結果を捨てる", async () => {
  const { model, update } = openEditor();
  await choose();
  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });
  update("changed on disk");
  expect(list().getByRole("alert").textContent).toMatch(
    /本文または選択範囲が変わりました/,
  );
  expect(list().queryByRole("button", { name: "置き換える" })).toBeNull();
  expect(model.getValue()).toBe(original);
});

test.each([
  { count: 6, output: "x".repeat(1_500_000) },
  { count: 3, output: "字".repeat(1_000_000) },
])(
  "連動する入力欄 $count か所への置換後の合計が上限を超える場合は本文を保持する",
  async ({ count, output }) => {
    const { model, pane } = openEditor();
    const fields = Array.from({ length: count }, () => "x").join("\n");
    act(() => {
      pane.createContextKey("inSnippetMode", true);
      pane.createContextKey("hasNextTabstop", true);
      model.setValue(fields);
      pane.setSelections(
        Array.from(
          { length: count },
          (_, index) => new Selection(index + 1, 1, index + 1, 2),
        ),
      );
    });
    vi.mocked(runIsolatedTextWorker).mockResolvedValueOnce(output);
    await choose();
    expect(list().getByText(new RegExp(`入力欄 ${count} か所`))).toBeTruthy();
    fireEvent.click(calculation());
    await list().findByText(/置き換え後の本文が上限を超えます/);
    expect(
      list().getByRole<HTMLButtonElement>("button", { name: "置き換える" })
        .disabled,
    ).toBe(true);
    expect(model.getValue()).toBe(fields);
    expect(list().getByRole("button", { name: "結果を選択" })).toBeTruthy();
  },
);

test.each([
  { operation: readScratchNote, action: "計算する" },
  { operation: readScratchSummary, action: "置き換える" },
])(
  "保存版の読み取りエラーでは対象の文字列を保持する ($action)",
  async ({ operation, action }) => {
    const { model } = openEditor();
    await choose();
    if (action === "置き換える") {
      fireEvent.click(calculation());
      await list().findByRole("textbox", { name: "計算結果" });
    }
    vi.mocked(operation).mockRejectedValueOnce(Error("private test marker"));
    fireEvent.click(list().getByRole("button", { name: action }));
    const error = await list().findByRole("alert");
    expect(error.textContent).toBe("スクラッチを読み込めませんでした。");
    expect(model.getValue()).toBe(original);
    expect(list().queryByRole("textbox", { name: "計算結果" })).toBeNull();
  },
);

test("タイムアウト後も値は残り、同じ入力で手動再試行できる", async () => {
  const { model } = openEditor();
  await choose();
  vi.mocked(runIsolatedTextWorker).mockImplementationOnce(
    (_request, _signal, failureMessage) =>
      Promise.reject(Error(failureMessage("timeout"))),
  );
  fireEvent.click(calculation());
  const error = await list().findByRole("alert");
  expect(error.textContent).toBe("計算が制限時間を超えました。");
  expect(
    list().getByRole<HTMLTextAreaElement>("textbox", { name: "渡す値" }).value,
  ).toBe("red");
  expect(model.getValue()).toBe(original);
  fireEvent.click(calculation());
  const result = await list().findByRole<HTMLTextAreaElement>("textbox", {
    name: "計算結果",
  });
  expect(result.value).toBe("RED");
});

test("CRLF の入力を表示と同じ LF で渡し、置換後も CRLF と BOM を保存できる", async () => {
  const { model, pane } = openEditor();
  act(() => {
    model.setValue("\ufefffirst red\r\nsecond red");
    pane.setSelection(model.getFullModelRange());
  });
  await choose();
  const input = list().getByRole<HTMLTextAreaElement>("textbox", {
    name: "渡す値",
  });
  expect(input.value).toBe("first red\nsecond red");
  vi.mocked(runIsolatedTextWorker).mockResolvedValueOnce(
    "first red\nsecond red",
  );
  fireEvent.click(calculation());
  await list().findByText("元の値と同じです。");
  expect(runIsolatedTextWorker).toHaveBeenCalledWith(
    expect.objectContaining({ input: { value: "first red\nsecond red" } }),
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(model.getValue(undefined, true)).toBe("\ufefffirst red\r\nsecond red");
  vi.mocked(runIsolatedTextWorker).mockResolvedValueOnce(
    "first GREEN\nsecond GREEN",
  );
  fireEvent.click(calculation());
  await list().findByRole("textbox", { name: "計算結果" });
  fireEvent.click(list().getByRole("button", { name: "置き換える" }));
  await waitFor(() =>
    expect(model.getValue(undefined, true)).toBe(
      "\ufefffirst GREEN\r\nsecond GREEN",
    ),
  );
});

test.each([
  { label: "NUL", output: "value\0text" },
  { label: "不正な UTF-16", output: "\ud800" },
])("$label を含む結果は保存できるファイルに反映しない", async ({ output }) => {
  const { model } = openEditor();
  vi.mocked(runIsolatedTextWorker).mockResolvedValueOnce(output);
  await choose();
  fireEvent.click(calculation());
  await list().findByText(/NUL または不正な Unicode/);
  expect(
    list().getByRole<HTMLButtonElement>("button", { name: "置き換える" })
      .disabled,
  ).toBe(true);
  expect(model.getValue()).toBe(original);
});
