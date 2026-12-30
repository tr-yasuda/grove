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
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor, type FileEditorProps } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({}),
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

const title = "表で編集";

async function openFile(
  path: string,
  after: string,
  overrides: Partial<FileEditorProps> = {},
) {
  const save = vi
    .fn<NonNullable<FileEditorProps["onSave"]>>()
    .mockResolvedValue(undefined);
  const props: FileEditorProps = {
    session: "billing",
    path,
    after,
    onSave: save,
    openLocation: async () => false,
    structureTreeOpen: false,
    setStructureTreeOpen: () => {},
    ...overrides,
  };
  const view = render(
    <SnippetLibrary>
      <FileEditor {...props} />
    </SnippetLibrary>,
  );
  const pane = editor
    .getEditors()
    .find((candidate) => view.container.contains(candidate.getDomNode()));
  const model = pane?.getModel();
  if (!pane || !model) throw Error("本文エディターを開けませんでした。");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: title })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  return { pane, model, save };
}

function openTable() {
  fireEvent.click(screen.getByRole("button", { name: "このファイルの操作" }));
  fireEvent.change(
    screen.getByRole("searchbox", { name: "ファイルの操作を検索" }),
    {
      target: { value: "CSV" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: title }));
  return within(screen.getByRole("dialog", { name: title }));
}

it("保存前のCSVの値を引用解除して集計し、空文字と空白、先頭ゼロを区別する", async () => {
  const { pane, save } = await openFile(
    "orders.csv",
    'code,name\n001,a\n"001",b\n1,c\n,d\n" ",e\n',
  );
  act(() => {
    pane.setPosition({ lineNumber: 4, column: 1 });
    pane.trigger("keyboard", "type", { text: "0" });
  });

  const table = openTable();
  fireEvent.click(
    table.getByRole("checkbox", { name: "1 行目を見出しに使う" }),
  );
  fireEvent.click(table.getByRole("button", { name: "列の集計" }));
  const summary = within(table.getByRole("region", { name: "列の集計" }));
  expect(
    summary.getByText("件数", { selector: "dt", exact: true })
      .nextElementSibling?.textContent,
  ).toBe("5");
  expect(
    summary.getByText("空欄", { selector: "dt", exact: true })
      .nextElementSibling?.textContent,
  ).toBe("1");
  expect(
    summary.getByText("異なる値", { selector: "dt", exact: true })
      .nextElementSibling?.textContent,
  ).toBe("4");
  const counts = summary
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .slice(0, 2)
        .map((cell) => cell.textContent),
    );
  expect(counts).toEqual([
    ['"001"', "2"],
    ['"01"', "1"],
    ["（空欄）", "1"],
    ['" "', "1"],
  ]);
  expect(save).not.toHaveBeenCalled();
});

it("同名見出しの列を番号で選び、複数の一致を行列ページをまたいでたどる", async () => {
  const source = Array.from({ length: 42 }, (_, row) =>
    Array.from({ length: 14 }, (_, column) => {
      if (row === 0) return "code";
      return column === 13 && (row === 1 || row === 41) ? "needle" : "other";
    }).join(","),
  ).join("\n");
  const { model, save } = await openFile("orders.csv", source);
  const table = openTable();
  fireEvent.click(
    table.getByRole("checkbox", { name: "1 行目を見出しに使う" }),
  );
  fireEvent.click(table.getByRole("button", { name: "列の集計" }));
  fireEvent.change(table.getByRole("combobox", { name: "集計する列" }), {
    target: { value: "13" },
  });
  expect(table.getByRole("option", { name: "14 列 · code" })).toHaveProperty(
    "selected",
    true,
  );
  const matchingRow = within(
    table
      .getAllByRole("row")
      .find((row) => within(row).queryByRole("cell", { name: '"needle"' }))!,
  );
  fireEvent.click(matchingRow.getByRole("button", { name: "元の行へ" }));
  const first = table.getByRole("button", { name: "2 行 14 列" });
  expect(document.activeElement).toBe(first);
  expect(first.getAttribute("aria-current")).toBe("location");
  fireEvent.keyDown(first, { key: "F3", isComposing: true });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "F3", ctrlKey: true });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "F3" });
  const last = table.getByRole("button", { name: "42 行 14 列" });
  expect(document.activeElement).toBe(last);
  expect(last.getAttribute("aria-current")).toBe("location");
  expect(table.getByRole("button", { name: "次の一致" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.keyDown(last, { key: "F3", shiftKey: true });
  expect(document.activeElement).toBe(
    table.getByRole("button", { name: "2 行 14 列" }),
  );
  expect(table.queryByRole("textbox")).toBeNull();
  expect(model.getValue()).toBe(source);
  expect(save).not.toHaveBeenCalled();
});

it("未確定のセル入力を集計せず、確定すると同じ集計パネルを更新する", async () => {
  const { model, save } = await openFile(
    "orders.csv",
    "id,name\n001,receipt\n",
  );
  const table = openTable();
  fireEvent.click(
    table.getByRole("checkbox", { name: "1 行目を見出しに使う" }),
  );
  const toggle = table.getByRole("button", { name: "列の集計" });
  fireEvent.click(toggle);
  const result = () => within(table.getByRole("region", { name: "列の集計" }));
  expect(result().getByRole("cell", { name: '"001"' })).toBeDefined();

  fireEvent.click(table.getByRole("button", { name: "2 行 1 列" }));
  const input = table.getByRole("textbox", { name: "2 行 1 列" });
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "009" } });
  expect(toggle).toHaveProperty("disabled", true);
  expect(table.queryByRole("region", { name: "列の集計" })).toBeNull();
  expect(document.activeElement).toBe(input);
  expect(model.getLineContent(2)).toBe("001,receipt");

  fireEvent.compositionEnd(input);
  fireEvent.click(table.getByRole("button", { name: "確定" }));
  expect(result().getByRole("cell", { name: '"009"' })).toBeDefined();
  expect(result().queryByRole("cell", { name: '"001"' })).toBeNull();
  expect(document.activeElement).toBe(
    table.getByRole("button", { name: "2 行 1 列" }),
  );
  expect(save).not.toHaveBeenCalled();
});

it.each(["本文の編集", "別モデルへの切り替え"])(
  "%s後は古い集計からセルへ移動できない",
  async (change) => {
    const { pane, model, save } = await openFile(
      "orders.csv",
      "id,name\n001,receipt\n",
    );
    const table = openTable();
    const toggle = table.getByRole("button", { name: "列の集計" });
    fireEvent.click(toggle);
    const differentModel = editor.createModel(
      "id,name\n002,receipt\n",
      "plaintext",
    );
    try {
      act(() => {
        if (change === "本文の編集") model.setValue(differentModel.getValue());
        else pane.setModel(differentModel);
      });
      const summary = within(table.getByRole("region", { name: "列の集計" }));
      expect(
        summary.getByText(
          "本文の版が変わりました。表を開き直すと集計できます。",
        ),
      ).toBeDefined();
      expect(summary.queryByRole("button", { name: "元の行へ" })).toBeNull();
      expect(table.queryByRole("textbox")).toBeNull();
      expect(save).not.toHaveBeenCalled();
    } finally {
      if (pane.getModel() === differentModel) act(() => pane.setModel(model));
      differentModel.dispose();
    }
  },
);

it("数値の要約は明示的に切り替え、集計から同じ最小値と除外行をたどる", async () => {
  const { model } = await openFile(
    "orders.csv",
    'amount,id\n001,a\n1,b\n2,c\n" ",d\n1e2,e\n,f\n',
  );
  const table = openTable();
  fireEvent.click(
    table.getByRole("checkbox", { name: "1 行目を見出しに使う" }),
  );
  fireEvent.click(table.getByRole("button", { name: "列の集計" }));
  const summary = within(table.getByRole("region", { name: "列の集計" }));
  const result = (label: string) =>
    summary.getByText(label, { selector: "dt", exact: true })
      .nextElementSibling;
  expect(summary.queryByText("合計", { exact: true })).toBeNull();
  const switchMode = summary.getByRole("button", {
    name: "数値の要約",
  });
  expect(switchMode.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(switchMode);
  expect(result("数値")?.textContent).toBe("3");
  expect(result("空欄")?.textContent).toBe("1");
  expect(result("対象外")?.textContent).toBe("2");
  expect(result("合計")?.textContent).toBe("4");
  expect(result("平均")?.textContent).toBe("≈1.333333");
  expect(result("最小")?.textContent).toBe("1");
  expect(result("最大")?.textContent).toBe("2");

  fireEvent.click(summary.getByRole("button", { name: "最小に該当する行へ" }));
  expect(document.activeElement).toBe(
    table.getByRole("button", { name: "2 行 1 列" }),
  );
  fireEvent.click(summary.getByRole("button", { name: "次の一致" }));
  expect(document.activeElement).toBe(
    table.getByRole("button", { name: "3 行 1 列" }),
  );
  fireEvent.click(
    summary.getByRole("button", { name: "対象外に該当する行へ" }),
  );
  expect(document.activeElement).toBe(
    table.getByRole("button", { name: "5 行 1 列" }),
  );
  fireEvent.click(summary.getByRole("button", { name: "次の一致" }));
  expect(document.activeElement).toBe(
    table.getByRole("button", { name: "6 行 1 列" }),
  );
  expect(table.queryByRole("textbox")).toBeNull();
  expect(model.getLineContent(5)).toBe('" ",d');
});

it("長い値の末尾を内訳で確認し、数値と文字列の表示を切り替えても本文を保つ", async () => {
  const prefix = "🍵".repeat(80);
  const source = prefix + "赤\n" + prefix + "青";
  const { model } = await openFile("orders.tsv", source);
  const table = openTable();
  fireEvent.click(table.getByRole("button", { name: "列の集計" }));
  const summary = within(table.getByRole("region", { name: "列の集計" }));
  fireEvent.click(summary.getAllByText("全文")[1]);
  const full = summary.getByDisplayValue('"' + prefix + '青"');
  expect(full.hasAttribute("readonly")).toBe(true);
  fireEvent.click(summary.getByRole("button", { name: "数値の要約" }));
  expect(summary.getAllByText("—")).toHaveLength(4);
  fireEvent.click(summary.getByRole("button", { name: "値の内訳" }));
  expect(summary.getAllByText("全文")).toHaveLength(2);
  expect(model.getValue()).toBe(source);
});

it("5,000種類の値の頻度を分けて表示し、最後のページから末尾の行を開く", async () => {
  const source = Array.from(
    { length: 5_000 },
    (_, row) => `value-${row + 1}`,
  ).join("\n");
  const { model } = await openFile("orders.csv", source);
  const table = openTable();
  fireEvent.click(table.getByRole("button", { name: "列の集計" }));
  const summary = within(table.getByRole("region", { name: "列の集計" }));
  expect(
    summary.getByText("異なる値", { exact: true }).nextElementSibling
      ?.textContent,
  ).toBe("5000");
  expect(summary.getAllByRole("row")).toHaveLength(21);
  expect(summary.queryByRole("cell", { name: '"value-5000"' })).toBeNull();
  const page = summary.getByRole("combobox", { name: "値のページ" });
  fireEvent.click(summary.getByRole("button", { name: "次の値" }));
  expect(summary.getByRole("cell", { name: '"value-21"' })).toBeTruthy();
  fireEvent.click(summary.getByRole("button", { name: "前の値" }));
  expect(summary.getByRole("cell", { name: '"value-1"' })).toBeTruthy();
  fireEvent.change(page, { target: { value: "250" } });
  expect(summary.getAllByRole("row")).toHaveLength(21);
  const tail = summary
    .getByRole("cell", { name: '"value-5000"' })
    .closest("tr");
  expect(tail).not.toBeNull();
  fireEvent.click(within(tail!).getByRole("button", { name: "元の行へ" }));
  expect(document.activeElement).toBe(
    table.getByRole("button", { name: "5000 行 1 列" }),
  );
  expect(table.queryByRole("textbox")).toBeNull();
  expect(model.getValue()).toBe(source);
});

it("未保存のCSVを表で編集し、一セルずつUndoとRedoしてBOM付きの本文を保存する", async () => {
  const original =
    '\uFEFF商品,数量,備考\r\n🍵,001,"旧\r\n品"\r\n抹茶,002,"  keep "\r\n';
  const draft =
    '\uFEFF区分商品,数量,備考\r\n🍵,001,"旧\r\n品"\r\n抹茶,002,"  keep "\r\n';
  const firstEdit =
    '\uFEFF区分商品,数量,備考\r\n🍵,001,"受領済,""確認""\r\n追記行"\r\n抹茶,002,"  keep "\r\n';
  const bothEdits =
    '\uFEFF区分商品,数量,備考\r\n🍵,001,"受領済,""確認""\r\n追記行"\r\n抹茶,0007,"  keep "\r\n';
  const onDirty = vi.fn<(dirty: boolean) => void>();
  const { model, pane, save } = await openFile("orders.CSV", original, {
    onDirty,
  });
  act(() => {
    pane.setPosition({ lineNumber: 1, column: 1 });
    pane.trigger("keyboard", "type", { text: "区分" });
  });

  const table = openTable();
  const cell = (name: string) => table.getByRole("button", { name });
  expect(cell("1 行 1 列").textContent).toBe("区分商品");
  expect(cell("2 行 3 列").textContent).toBe("旧↵品");
  expect(cell("3 行 3 列").textContent).toBe("  keep ");
  fireEvent.click(cell("2 行 3 列"));
  const description = table.getByRole<HTMLTextAreaElement>("textbox", {
    name: "2 行 3 列",
  });
  expect(description.value).toBe("旧\n品");
  fireEvent.change(description, { target: { value: '受領済,"確認"\n追記行' } });
  expect(model.getValue(undefined, true)).toBe(draft);
  fireEvent.click(cell("確定"));
  expect(model.getValue(undefined, true)).toBe(firstEdit);
  expect(onDirty).toHaveBeenLastCalledWith(true);
  expect(cell("2 行 3 列").textContent).toBe('受領済,"確認"↵追記行');
  expect(document.activeElement).toBe(cell("2 行 3 列"));

  fireEvent.click(cell("3 行 2 列"));
  const quantity = table.getByRole("textbox", { name: "3 行 2 列" });
  fireEvent.change(quantity, { target: { value: "0007" } });
  fireEvent.keyDown(quantity, { key: "Enter", ctrlKey: true });
  expect(model.getValue(undefined, true)).toBe(bothEdits);
  fireEvent.click(cell("本文に戻る"));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(pane.hasTextFocus()).toBe(true);

  await act(() => model.undo());
  expect(model.getValue(undefined, true)).toBe(firstEdit);
  await act(() => model.undo());
  expect(model.getValue(undefined, true)).toBe(draft);
  await act(() => model.redo());
  expect(model.getValue(undefined, true)).toBe(firstEdit);
  await act(() => model.redo());
  expect(model.getValue(undefined, true)).toBe(bothEdits);

  const reopened = openTable();
  const back = reopened.getByRole("button", { name: "本文に戻る" });
  fireEvent.keyDown(back, { key: "s", metaKey: true, repeat: true });
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(back, { key: "s", metaKey: true });
  await reopened.findByText("保存済み");
  expect(save.mock.calls.map(([text]) => text)).toEqual([bothEdits]);
});

it("セルのIME変換中と未確定の間は別セルや保存へ進まず、取消で元のセルに戻る", async () => {
  const onDirty = vi.fn<(dirty: boolean) => void>();
  const original = "id,name\n001,receipt\n";
  const { model, save } = await openFile("orders.csv", original, { onDirty });
  const table = openTable();
  const selected = table.getByRole("button", { name: "2 行 2 列" });
  fireEvent.click(selected);
  const input = table.getByRole<HTMLTextAreaElement>("textbox", {
    name: "2 行 2 列",
  });
  expect(document.activeElement).toBe(input);
  expect(onDirty).toHaveBeenLastCalledWith(true);
  fireEvent.change(input, { target: { value: "編集中" } });
  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, isComposing: true });
  fireEvent.click(table.getByRole("button", { name: "確定" }));
  fireEvent.keyDown(input, { key: "s", ctrlKey: true });
  fireEvent.click(table.getByRole("button", { name: "本文に戻る" }));
  expect(table.queryByRole("alert")).toBeNull();
  expect(input.value).toBe("編集中");
  expect(document.activeElement).toBe(input);
  expect(model.getValue()).toBe(original);
  expect(save).not.toHaveBeenCalled();

  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, repeat: true });
  expect(input.value).toBe("編集中");
  fireEvent.click(table.getByRole("button", { name: "2 行 1 列" }));
  const warning = "セルを確定するか、入力を取り消してください。";
  expect(table.getByRole("alert").textContent).toBe(warning);
  expect(table.queryByRole("textbox", { name: "2 行 1 列" })).toBeNull();
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "未確定の本文" } });
  expect(table.queryByRole("alert")).toBeNull();
  fireEvent(
    screen.getByRole("dialog", { name: title }),
    new Event("cancel", { cancelable: true }),
  );
  expect(table.getByRole("alert").textContent).toBe(warning);
  fireEvent.change(input, { target: { value: "保存前の入力" } });
  fireEvent.click(table.getByRole("button", { name: "保存" }));
  expect(table.getByRole("alert").textContent).toBe(warning);
  expect(input.value).toBe("保存前の入力");
  expect(model.getValue()).toBe(original);
  expect(save).not.toHaveBeenCalled();

  fireEvent.click(table.getByRole("button", { name: "取消" }));
  expect(table.queryByRole("textbox")).toBeNull();
  expect(table.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(selected);
  expect(onDirty).toHaveBeenLastCalledWith(false);
  expect(table.getByRole("button", { name: "保存" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(selected.textContent).toBe("receipt");
});

it("保存中は再度の保存やセル選択を受け付けず、外部変更で書き込めない場合に確定した本文を残す", async () => {
  const { model, save } = await openFile(
    "orders.csv",
    "id,name\n001,receipt\n",
  );
  const rejected = deferred<Error>();
  save.mockImplementationOnce(async () => {
    throw await rejected.promise;
  });
  const table = openTable();
  const saveButton = table.getByRole("button", { name: "保存" });
  fireEvent.click(table.getByRole("button", { name: "2 行 1 列" }));
  fireEvent.change(table.getByRole("textbox", { name: "2 行 1 列" }), {
    target: { value: "009" },
  });
  fireEvent.click(table.getByRole("button", { name: "確定" }));
  fireEvent.click(saveButton);
  expect(table.getByText("保存中…", { exact: true })).toBeDefined();
  expect(saveButton).toHaveProperty("disabled", true);
  const another = table.getByRole("button", { name: "2 行 2 列" });
  fireEvent.keyDown(another, { key: "s", ctrlKey: true });
  fireEvent.click(another);
  expect(table.queryByRole("textbox")).toBeNull();
  expect(save.mock.calls.map(([text]) => text)).toEqual([
    "id,name\n009,receipt\n",
  ]);

  await act(async () =>
    rejected.resolve(new Error("ファイルが外部で変更されました。")),
  );
  expect(table.getByRole("alert").textContent).toContain(
    "ファイルが外部で変更されました。",
  );
  expect(table.getByText("未保存", { exact: true })).toBeDefined();
  expect(table.getByRole("button", { name: "2 行 1 列" }).textContent).toBe(
    "009",
  );
  fireEvent.click(table.getByRole("button", { name: "本文に戻る" }));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(model.getValue()).toBe("id,name\n009,receipt\n");
});

it("表の最後の行と列を開き、見出しと画面内のセルを矢印キーで行き来する", async () => {
  const original = Array.from({ length: 42 }, (_, row) =>
    Array.from({ length: 13 }, (_, column) => `R${row + 1}C${column + 1}`).join(
      ",",
    ),
  ).join("\n");
  const { model } = await openFile("wide.csv", original);
  const table = openTable();
  const toggle = table.getByRole("checkbox", { name: "1 行目を見出しに使う" });
  const save = table.getByRole("button", { name: "保存" });
  const previousRows = table.getByRole("button", { name: "前の行" });
  const nextRows = table.getByRole("button", { name: "次の行" });
  const previousColumns = table.getByRole("button", { name: "前の列" });
  const nextColumns = table.getByRole("button", { name: "次の列" });
  expect(table.getByText("行 1–40 / 42 · 列 1–12 / 13")).toBeDefined();
  expect(previousRows).toHaveProperty("disabled", true);
  expect(previousColumns).toHaveProperty("disabled", true);
  expect(table.queryByRole("button", { name: "41 行 1 列" })).toBeNull();
  expect(table.queryByRole("button", { name: "1 行 13 列" })).toBeNull();

  fireEvent.click(toggle);
  expect(table.getByText("行 2–41 / 42 · 列 1–12 / 13")).toBeDefined();
  fireEvent.click(nextRows);
  fireEvent.click(nextColumns);
  expect(table.getByText("行 42–42 / 42 · 列 13–13 / 13")).toBeDefined();
  expect(nextRows).toHaveProperty("disabled", true);
  expect(nextColumns).toHaveProperty("disabled", true);
  const lastCell = table.getByRole("button", { name: "42 行 13 列" });
  const heading = table.getByRole("button", {
    name: "1 行 13 列",
  });
  expect(lastCell.textContent).toBe("R42C13");
  expect(heading.textContent).toBe("R1C13");
  act(() => lastCell.focus());
  fireEvent.keyDown(lastCell, { key: "ArrowUp", shiftKey: true });
  expect(document.activeElement).toBe(lastCell);
  fireEvent.keyDown(lastCell, { key: "ArrowRight" });
  expect(document.activeElement).toBe(lastCell);
  fireEvent.keyDown(lastCell, { key: "ArrowUp" });
  expect(document.activeElement).toBe(heading);
  fireEvent.keyDown(heading, { key: "ArrowDown" });
  expect(document.activeElement).toBe(lastCell);

  fireEvent.click(heading);
  expect(toggle).toHaveProperty("disabled", true);
  expect(previousRows).toHaveProperty("disabled", true);
  expect(previousColumns).toHaveProperty("disabled", true);
  fireEvent.click(table.getByRole("button", { name: "確定" }));
  expect(table.queryByRole("textbox", { name: "1 行 13 列" })).toBeNull();
  expect(model.getValue()).toBe(original);
  expect(save).toHaveProperty("disabled", true);
  expect(document.activeElement).toBe(heading);

  fireEvent.click(heading);
  fireEvent.change(table.getByRole("textbox", { name: "1 行 13 列" }), {
    target: { value: "金額" },
  });
  fireEvent.click(table.getByRole("button", { name: "確定" }));
  expect(
    within(table.getByRole("columnheader", { name: "金額" })).getByRole(
      "button",
      { name: "1 行 13 列" },
    ),
  ).toBeDefined();
  expect(table.getByRole("button", { name: "42 行 13 列" }).textContent).toBe(
    "R42C13",
  );
  expect(model.getLineContent(1)).toBe(
    "R1C1,R1C2,R1C3,R1C4,R1C5,R1C6,R1C7,R1C8,R1C9,R1C10,R1C11,R1C12,金額",
  );

  fireEvent.click(previousRows);
  fireEvent.click(previousColumns);
  expect(table.getByText("行 2–41 / 42 · 列 1–12 / 13")).toBeDefined();
  const secondColumn = table.getByRole("button", {
    name: "2 行 2 列",
  });
  const firstColumn = table.getByRole("button", {
    name: "2 行 1 列",
  });
  act(() => secondColumn.focus());
  fireEvent.keyDown(secondColumn, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(firstColumn);
  fireEvent.keyDown(firstColumn, { key: "ArrowRight" });
  expect(document.activeElement).toBe(secondColumn);
  fireEvent.click(toggle);
  expect(table.getByText("行 1–40 / 42 · 列 1–12 / 13")).toBeDefined();
  const top = table.getByRole("button", { name: "1 行 2 列" });
  const below = table.getByRole("button", { name: "2 行 2 列" });
  fireEvent.keyDown(below, { key: "ArrowUp" });
  expect(document.activeElement).toBe(top);
  fireEvent.keyDown(top, { key: "ArrowDown" });
  expect(document.activeElement).toBe(below);
  expect(fireEvent.keyDown(below, { key: "Tab" })).toBe(true);
});

it("2ページ目で見出しを有効にすると、表示範囲がデータ行の先頭へ戻る", async () => {
  const source = [
    "商品",
    ...Array.from({ length: 40 }, (_, row) => `商品${row + 1}`),
  ].join("\n");
  await openFile("catalog.csv", source);
  const table = openTable();
  fireEvent.click(table.getByRole("button", { name: "次の行" }));
  expect(table.getByText("行 41–41 / 41 · 列 1–1 / 1")).toBeDefined();
  expect(table.getByRole("button", { name: "41 行 1 列" }).textContent).toBe(
    "商品40",
  );

  fireEvent.click(
    table.getByRole("checkbox", { name: "1 行目を見出しに使う" }),
  );
  expect(table.getByText("行 2–41 / 41 · 列 1–1 / 1")).toBeDefined();
  expect(table.getByRole("columnheader", { name: "商品" })).toBeDefined();
  expect(table.getByRole("button", { name: "2 行 1 列" }).textContent).toBe(
    "商品1",
  );
  expect(table.queryByRole("button", { name: "次の行" })).toBeNull();
});

it("見出しだけのCSVはデータ行0件を表示し、見出し自体は編集できる", async () => {
  const { model } = await openFile("headers.csv", "商品,数量\n");
  const table = openTable();
  fireEvent.click(
    table.getByRole("checkbox", { name: "1 行目を見出しに使う" }),
  );
  expect(table.getByText("行 0 / 1 · 列 1–2 / 2")).toBeDefined();
  expect(table.queryByRole("rowheader")).toBeNull();
  expect(table.queryByRole("button", { name: "次の行" })).toBeNull();
  const heading = within(table.getByRole("columnheader", { name: "数量" }));
  fireEvent.click(heading.getByRole("button", { name: "1 行 2 列" }));
  fireEvent.change(table.getByRole("textbox", { name: "1 行 2 列" }), {
    target: { value: "注文数" },
  });
  fireEvent.click(table.getByRole("button", { name: "確定" }));
  expect(table.getByRole("columnheader", { name: "注文数" })).toBeDefined();
  expect(model.getValue()).toBe("商品,注文数\n");
});

it.each([
  {
    name: "列数の不一致",
    source: "id,name\n001",
    reason: /行ごとの列数または CSV の引用/,
  },
  {
    name: "混在する改行",
    source: "id,name\r\n001,receipt\n",
    reason: /改行コードが混在/,
  },
  {
    name: "101列",
    source: Array(101).fill("field").join(","),
    reason: /表の上限は本文 512 KiB、5000 行、100 列、50000 セル/,
  },
])("$nameのCSVは理由を表示して本文に戻れる", async ({ source, reason }) => {
  const { pane } = await openFile("orders.csv", source);
  const before = pane.getValue();
  const table = openTable();
  expect(table.getByRole("alert").textContent).toMatch(reason);
  expect(table.queryByRole("table")).toBeNull();
  expect(table.queryByRole("button", { name: "保存" })).toBeNull();
  fireEvent.click(table.getByRole("button", { name: "本文に戻る" }));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(pane.hasTextFocus()).toBe(true);
  expect(pane.getValue()).toBe(before);
});

it("1列のTSVでは境界を変える入力を保持して理由を表示し、修正してから確定できる", async () => {
  const original = "id\n009";
  const { model, save } = await openFile("orders.tsv", original);
  const table = openTable();
  fireEvent.click(table.getByRole("button", { name: "1 行 1 列" }));
  const input = table.getByRole<HTMLTextAreaElement>("textbox", {
    name: "1 行 1 列",
  });
  const apply = table.getByRole("button", { name: "確定" });
  for (const [value, message] of [
    ["別\t列\n追加", "TSV のセルにはタブや改行を入れられません。"],
    ["\uFEFFimported", "TSV の先頭セルは BOM と同じ文字で始められません。"],
    ["\0id", "セルの入力に保存できない文字があります。"],
    ["", "行、列、末尾の改行を保てない入力です。"],
  ]) {
    fireEvent.change(input, { target: { value } });
    expect(table.queryByRole("alert")).toBeNull();
    fireEvent.click(apply);
    expect(table.getByRole("alert").textContent).toBe(message);
    expect(input.value).toBe(value);
    expect(document.activeElement).toBe(input);
    expect(model.getValue()).toBe(original);
    expect(save).not.toHaveBeenCalled();
  }

  fireEvent.change(input, { target: { value: "受付番号" } });
  fireEvent.keyDown(input, { key: "Enter", metaKey: true });
  expect(table.queryByRole("textbox")).toBeNull();
  expect(table.queryByRole("alert")).toBeNull();
  expect(table.getByRole("button", { name: "1 行 1 列" }).textContent).toBe(
    "受付番号",
  );
  fireEvent.click(table.getByRole("button", { name: "保存" }));
  await table.findByText("保存済み");
  expect(save.mock.calls.map(([text]) => text)).toEqual(["受付番号\n009"]);
});

it("読み取り専用TSVで空セルと長い値を全文表示し、編集や保存は求めない", async () => {
  const description =
    '  "\u65e5本語,quoted" ' + "領収書の詳細".repeat(14) + "  ";
  const source = `id\tnotes\n007\t${description}\n008\t`;
  const onDirty = vi.fn<(dirty: boolean) => void>();
  const { model } = await openFile("archive.tsv", source, {
    onSave: undefined,
    onDirty,
  });
  const table = openTable();
  expect(table.getByText("読み取り専用", { exact: true })).toBeDefined();
  expect(table.queryByRole("button", { name: "保存" })).toBeNull();
  const note = table.getByRole("button", { name: "2 行 2 列" });
  const empty = table.getByRole("button", { name: "3 行 2 列" });
  expect(empty.textContent).toBe("—");
  fireEvent.click(note);
  const preview = table.getByRole<HTMLTextAreaElement>("textbox", {
    name: "2 行 2 列",
  });
  expect(preview.value).toBe(description);
  expect(preview.readOnly).toBe(true);
  expect(document.activeElement).toBe(preview);
  expect(table.queryByRole("button", { name: "確定" })).toBeNull();
  fireEvent.click(empty);
  const blank = table.getByRole<HTMLTextAreaElement>("textbox", {
    name: "3 行 2 列",
  });
  expect(blank.value).toBe("");
  expect(blank.readOnly).toBe(true);
  fireEvent.click(table.getByRole("button", { name: "値を閉じる" }));
  expect(table.queryByRole("textbox")).toBeNull();
  expect(document.activeElement).toBe(empty);
  expect(onDirty.mock.calls).not.toContainEqual([true]);
  expect(model.getValue()).toBe(source);
});
