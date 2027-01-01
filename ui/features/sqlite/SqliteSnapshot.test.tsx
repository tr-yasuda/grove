// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SnapshotPairRead } from "../../../src/modules/preview/sqliteSnapshot.ts";
import { deferred } from "../../../test/deferred.ts";
import SqliteSnapshot from "./SqliteSnapshot.tsx";
import type {
  SnapshotWorkerReply,
  SnapshotTablePreview,
} from "./snapshot.worker.ts";
import type {
  RowComparisonReply,
  RowDifferences,
} from "./snapshotRowComparison.ts";

const workers: ControlledWorker[] = [];

class ControlledWorker {
  onmessage: ((event: MessageEvent<SnapshotWorkerReply>) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage = vi.fn<(request: unknown) => void>();
  terminate = vi.fn();

  constructor() {
    workers.push(this);
  }

  pendingReply() {
    const listener = this.onmessage;
    return (data: SnapshotWorkerReply) => {
      act(() => listener?.(new MessageEvent("message", { data })));
    };
  }

  reply(data: SnapshotWorkerReply) {
    this.pendingReply()(data);
  }
}

beforeEach(() => {
  vi.stubGlobal("Worker", ControlledWorker);
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  workers.length = 0;
});

function preview(...rows: SnapshotTablePreview["rows"]): SnapshotTablePreview {
  return {
    columns: ["label"],
    plan: null,
    rows,
    definition: "CREATE TABLE orders (label TEXT)",
    moreRows: false,
    omittedColumns: false,
    foreignKeys: {
      outgoing: { keys: [], more: false },
      incoming: { keys: [], more: false },
    },
  };
}

const tableNames = ["orders", "items", "products"];
function opened(
  worker: ControlledWorker,
  table = preview(["注文"]),
  names = tableNames,
  selected = 0,
) {
  worker.reply({
    kind: "opened",
    catalog: {
      names: names.map((label) => ({ label, id: label })),
      moreTables: false,
    },
    selected,
    table,
  });
}

function snapshot(props: Partial<ComponentProps<typeof SqliteSnapshot>> = {}) {
  return (
    <SqliteSnapshot
      session="orders-session"
      path="orders.sqlite"
      projectFiles={["orders.sqlite", "after.db", "notes.md"]}
      bytes={new ArrayBuffer(8)}
      readingSource={false}
      onOpened={() => {}}
      onReload={() => {}}
      {...props}
    />
  );
}

const tablePicker = () => screen.getByRole("combobox", { name: "テーブル" });
const tableRows = () => screen.queryByRole("region", { name: "テーブルの行" });

it("静止コピーの表示中の3行を選択せずに転置し、対応する列名と値を読む", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [browser] = workers;
  opened(browser, {
    ...preview(["A", null], ["B", { bytes: 4 }], ["C", "備考"]),
    columns: ["番号", "説明"],
    moreRows: true,
    omittedColumns: true,
  });
  const transpose = screen.getByRole("button", { name: "行と列を入れ替える" });
  expect(screen.getByRole("columnheader", { name: "説明" })).toBeDefined();

  transpose.focus();
  await user.keyboard("[Space]");
  expect(document.activeElement).toBe(transpose);
  expect(transpose.getAttribute("aria-pressed")).toBe("true");
  const rows = within(screen.getByRole("region", { name: "テーブルの行" }));
  expect(rows.getAllByRole("columnheader")).toEqual(
    ["元の列", "表示行 1", "表示行 2", "表示行 3"].map((name) =>
      rows.getByRole("columnheader", { name }),
    ),
  );
  expect(
    within(rows.getByRole("row", { name: "番号 A B C" }))
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["A", "B", "C"]);
  expect(
    within(rows.getByRole("row", { name: "説明 NULL BLOB (4 B) 備考" }))
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["NULL", "BLOB (4 B)", "備考"]);
  expect(
    screen.getByText("3 行を表示中。続く行は省略しています。"),
  ).toBeDefined();
  expect(screen.getByText("一部の列を省略しています。")).toBeDefined();

  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "テーブルの行" }),
  );
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(transpose);
  await user.keyboard("[Space]");
  expect(transpose.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("columnheader", { name: "説明" })).toBeDefined();
  expect(browser.postMessage).toHaveBeenCalledOnce();
});

it("絞り込みと解除で向きを保ち、別のテーブルを選ぶと通常表示に戻る", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [browser] = workers;
  const all = preview(["発送済み"], ["未処理"], ["発送済み"]);
  opened(browser, all);
  const transpose = screen.getByRole("button", { name: "行と列を入れ替える" });
  await user.click(transpose);
  await user.click(screen.getByText("行を絞り込む"));
  await user.type(screen.getByRole("textbox", { name: "値" }), "未処理");
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  expect(tableRows()).toBeNull();
  browser.reply({ kind: "table", table: preview(["未処理"]) });
  expect(transpose.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("columnheader", { name: "表示行 1" })).toBeDefined();
  expect(screen.queryByRole("columnheader", { name: "表示行 2" })).toBeNull();
  expect(screen.getByRole("cell", { name: "未処理" })).toBeDefined();
  expect(screen.queryByRole("cell", { name: "発送済み" })).toBeNull();

  await user.clear(screen.getByRole("textbox", { name: "値" }));
  await user.type(screen.getByRole("textbox", { name: "値" }), "返品");
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  browser.reply({ kind: "table", table: preview() });
  expect(transpose.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("一致する行がありません。")).toBeDefined();
  expect(screen.queryByRole("columnheader", { name: "表示行 1" })).toBeNull();
  expect(screen.queryByRole("cell", { name: "未処理" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "解除" }));
  browser.reply({ kind: "table", table: all });
  expect(transpose.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("columnheader", { name: "表示行 3" })).toBeDefined();

  await user.selectOptions(tablePicker(), "items");
  browser.reply({
    kind: "table",
    table: { ...preview(["商品"]), columns: ["品名"] },
  });
  expect(
    screen
      .getByRole("button", { name: "行と列を入れ替える" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  expect(screen.getByRole("columnheader", { name: "品名" })).toBeDefined();
});

it("同名のテーブルを静止コピーから再読み込みすると通常表示に戻る", async () => {
  const user = userEvent.setup();
  const rendered = render(snapshot());
  opened(workers[0], preview(["前の注文"]));
  await user.click(screen.getByRole("button", { name: "行と列を入れ替える" }));
  expect(screen.getByRole("columnheader", { name: "表示行 1" })).toBeDefined();

  rendered.rerender(snapshot({ bytes: new ArrayBuffer(8) }));
  opened(workers[1], preview(["新しい注文"]));
  expect(
    screen
      .getByRole("button", { name: "行と列を入れ替える" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  expect(screen.getByRole("columnheader", { name: "label" })).toBeDefined();
  expect(screen.getByRole("cell", { name: "新しい注文" })).toBeDefined();
});

it.each([
  ["中止", "絞り込みを中止しました。"],
  [
    "送信失敗",
    "絞り込みを完了できませんでした。コピーを再読み込みしてください。",
  ],
  [
    "読み取り失敗",
    "絞り込みを完了できませんでした。コピーを再読み込みしてください。",
  ],
  [
    "応答の受信失敗",
    "絞り込みを完了できませんでした。コピーを再読み込みしてください。",
  ],
  [
    "失敗応答",
    "絞り込みを完了できませんでした。コピーを再読み込みしてください。",
  ],
] as const)(
  "転置後の絞り込みが%sで終わっても古い行は表示せず、新しいコピーを開ける",
  async (ending, notice) => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    const rendered = render(snapshot({ onReload }));
    const [browser] = workers;
    opened(browser, preview(["古い注文"]));
    await user.click(
      screen.getByRole("button", { name: "行と列を入れ替える" }),
    );
    expect(
      screen.getByRole("columnheader", { name: "表示行 1" }),
    ).toBeDefined();

    await user.click(screen.getByText("行を絞り込む"));
    await user.type(screen.getByRole("textbox", { name: "値" }), "未処理");
    if (ending === "送信失敗") {
      browser.postMessage.mockImplementationOnce(() => {
        throw Error("Worker is unavailable");
      });
    }
    const lateReply = browser.pendingReply();
    const lateError = browser.onerror;
    await user.click(screen.getByRole("button", { name: "絞り込む" }));
    if (ending === "中止") {
      await user.click(screen.getByRole("button", { name: "中止" }));
      act(() => lateError?.());
    } else if (ending === "読み取り失敗") {
      act(() => browser.onerror?.());
    } else if (ending === "応答の受信失敗") {
      act(() => browser.onmessageerror?.());
    } else if (ending === "失敗応答") {
      browser.reply({ kind: "failed" });
    }

    expect(screen.getByText(notice)).toBeDefined();
    expect(tableRows()).toBeNull();
    expect(
      screen.queryByRole("button", { name: "行と列を入れ替える" }),
    ).toBeNull();
    lateReply({ kind: "table", table: preview(["失効した注文"]) });
    expect(tableRows()).toBeNull();

    await user.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(onReload).toHaveBeenCalledOnce();
    rendered.rerender(snapshot({ bytes: new ArrayBuffer(16), onReload }));
    opened(workers[1], preview(["更新後の注文"]));
    lateReply({ kind: "table", table: preview(["失効した注文"]) });
    expect(screen.getByRole("cell", { name: "更新後の注文" })).toBeDefined();
    expect(screen.queryByRole("cell", { name: "失効した注文" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "行と列を入れ替える" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  },
);

it("コピーの読み取りを起動できなかったときは再読み込みしてから転置できる", async () => {
  const user = userEvent.setup();
  const onReload = vi.fn();
  vi.stubGlobal("Worker", function () {
    throw Error("Worker is unavailable");
  });
  const rendered = render(snapshot({ onReload }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "スナップショットを開けませんでした。別のコピーをお試しください。",
  );
  expect(tableRows()).toBeNull();
  expect(
    screen.queryByRole("button", { name: "行と列を入れ替える" }),
  ).toBeNull();

  await user.click(screen.getByRole("button", { name: "再読み込み" }));
  expect(onReload).toHaveBeenCalledOnce();
  vi.stubGlobal("Worker", ControlledWorker);
  rendered.rerender(snapshot({ bytes: new ArrayBuffer(16), onReload }));
  opened(workers[0], preview(["読み直した注文"]));
  await user.click(screen.getByRole("button", { name: "行と列を入れ替える" }));
  expect(screen.getByRole("columnheader", { name: "表示行 1" })).toBeDefined();
  expect(screen.getByRole("cell", { name: "読み直した注文" })).toBeDefined();
});

it("転置から開いた列の集計を中止して表に戻り、コピーを開き直したときに古い集計を残さない", async () => {
  const user = userEvent.setup();
  const rendered = render(snapshot());
  opened(workers[0], preview(["注文"]));
  await user.click(screen.getByRole("button", { name: "行と列を入れ替える" }));

  const opener = screen.getByRole("button", { name: "列を集計" });
  await user.click(opener);
  const dialog = within(screen.getByRole("dialog", { name: "列を集計" }));
  expect(dialog.getByText("orders")).toBeDefined();
  await user.click(dialog.getByRole("button", { name: "中止" }));

  expect(screen.queryByRole("dialog", { name: "列を集計" })).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(screen.getByRole("columnheader", { name: "表示行 1" })).toBeDefined();
  expect(screen.getByRole("cell", { name: "注文" })).toBeDefined();

  await user.click(opener);
  expect(screen.getByRole("dialog", { name: "列を集計" })).toBeDefined();
  rendered.rerender(snapshot({ bytes: new ArrayBuffer(16) }));
  expect(screen.queryByRole("dialog", { name: "列を集計" })).toBeNull();
  opened(workers[3], preview(["更新後の注文"]));
  expect(screen.queryByRole("dialog", { name: "列を集計" })).toBeNull();
  expect(screen.getByRole("cell", { name: "更新後の注文" })).toBeDefined();
});

it("絞り込み中の表を選んでコピー全体を比較し、格納型や欠けた列を見分ける", async () => {
  const user = userEvent.setup();
  const before = Uint8Array.of(1).buffer;
  const after = Uint8Array.of(2).buffer;
  const invoke = vi.fn<Window["grove"]["invoke"]>().mockResolvedValue({
    kind: "sqlite",
    before,
    after,
  } satisfies SnapshotPairRead);
  vi.stubGlobal("grove", { invoke });
  render(snapshot());
  const [browser] = workers;
  const table = { ...preview(["未処理"]), columns: ["状態"] };
  const opener = screen.getByRole<HTMLButtonElement>("button", {
    name: "行を比較",
  });
  expect(opener.disabled).toBe(true);
  opened(browser, table);
  await user.selectOptions(tablePicker(), "items");
  browser.reply({ kind: "table", table });
  await user.click(screen.getByText("行を絞り込む"));
  const value = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "値",
  });
  await user.type(value, "未処理");
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  browser.reply({ kind: "table", table });
  await user.click(opener);
  const dialog = within(
    screen.getByRole("dialog", { name: "SQLite の行比較" }),
  );
  expect(dialog.getByText("items")).toBeDefined();
  const picker = dialog.getByRole("combobox", { name: "比較先" });
  expect(document.activeElement).toBe(picker);
  await user.selectOptions(picker, "after.db");
  await user.click(dialog.getByRole("button", { name: "比較を実行" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "sqliteSnapshotPair",
    "orders-session",
    "orders.sqlite",
    "after.db",
  );
  const comparison = workers[1];
  expect(comparison.postMessage).toHaveBeenCalledExactlyOnceWith(
    { kind: "compareRows", tableId: "items", before, after },
    [before, after],
  );
  const editedKey = {
    type: "blob",
    value: { bytes: 1 },
    keyPreview: "X'01'",
  } as const;
  const deletedKey = {
    type: "blob",
    value: { bytes: 1 },
    keyPreview: "X'02'",
  } as const;
  const insertedKey = {
    type: "blob",
    value: { bytes: 1 },
    keyPreview: "X'03'",
  } as const;
  await act(async () =>
    comparison.reply({
      kind: "rowsCompared",
      comparison: {
        kind: "compared",
        columns: ["id", "状態", "金額", "備考"],
        keyColumns: [0],
        counts: { added: 1, changed: 1, removed: 1 },
        changes: [
          {
            kind: "changed",
            before: [
              editedKey,
              { type: "text", value: "未処理\0担当" },
              { type: "integer", value: "1" },
              null,
            ],
            after: [
              editedKey,
              { type: "text", value: "処理済み" },
              { type: "real", value: "1" },
              { type: "null", value: null },
            ],
            changedColumns: [1, 2, 3],
          },
          {
            kind: "removed",
            before: [
              deletedKey,
              { type: "text", value: { kind: "invalidText" } },
              { type: "integer", value: "3" },
              null,
            ],
            after: null,
            changedColumns: [],
          },
          {
            kind: "added",
            before: null,
            after: [
              insertedKey,
              { type: "text", value: "新規" },
              { type: "integer", value: "8" },
              { type: "null", value: null },
            ],
            changedColumns: [],
          },
        ],
      } satisfies RowDifferences,
    }),
  );
  expect(comparison.terminate).toHaveBeenCalledOnce();
  expect(dialog.getByText("追加 1 行・変更 1 行・削除 1 行")).toBeDefined();
  const diff = within(dialog.getByRole("list", { name: "行の差分" }));
  const details = within(
    dialog.getByRole("table", { name: "選択した行の差分" }),
  );
  expect(
    details.getByRole("rowheader", { name: /^id\s*主キー$/ }),
  ).toBeDefined();
  expect(
    details.getByRole("rowheader", { name: /^金額\s*変更$/ }),
  ).toBeDefined();
  const amount = within(details.getByRole("row", { name: /^金額/ }));
  const [beforeAmount, afterAmount] = amount.getAllByRole("cell");
  expect(within(beforeAmount).getByText("INTEGER")).toBeDefined();
  expect(within(afterAmount).getByText("REAL")).toBeDefined();
  expect(within(beforeAmount).getByText("1")).toBeDefined();
  expect(within(afterAmount).getByText("1")).toBeDefined();
  expect(details.getByText("未処理\\0担当")).toBeDefined();
  expect(details.getByRole("cell", { name: "列なし" })).toBeDefined();
  expect(details.getByRole("cell", { name: "NULL" })).toBeDefined();
  expect(
    details.getAllByRole("cell", { name: /^BLOB \(1 B\)\s*X'01'$/ }),
  ).toHaveLength(2);
  const deleted = diff.getByRole("button", { name: /^削除\s*X'02'$/ });
  await user.click(deleted);
  expect(deleted.getAttribute("aria-pressed")).toBe("true");
  expect(details.getAllByRole("cell", { name: "行なし" })).toHaveLength(4);
  expect(
    details.getByRole("cell", { name: /不正な符号化の文字列/ }),
  ).toBeDefined();
  await user.click(diff.getByRole("button", { name: /^追加\s*X'03'$/ }));
  expect(details.getByText("新規")).toBeDefined();
  await user.click(dialog.getByText("閉じる"));
  expect(document.activeElement).toBe(opener);
  expect(value.value).toBe("未処理");
  expect(screen.getByRole("cell", { name: "未処理" })).toBeDefined();
});

it("行比較を中止すると遅れて届いた結果を表示せず、再試行で差分なしと未比較を区別する", async () => {
  const user = userEvent.setup();
  const invoke = vi.fn<Window["grove"]["invoke"]>().mockResolvedValue({
    kind: "sqlite",
    before: Uint8Array.of(1).buffer,
    after: Uint8Array.of(2).buffer,
  } satisfies SnapshotPairRead);
  vi.stubGlobal("grove", { invoke });
  render(snapshot());
  opened(workers[0]);
  await user.click(screen.getByRole("button", { name: "行を比較" }));
  const dialog = within(
    screen.getByRole("dialog", { name: "SQLite の行比較" }),
  );
  await user.selectOptions(
    dialog.getByRole("combobox", { name: "比較先" }),
    "after.db",
  );
  const compare = dialog.getByRole("button", { name: "比較を実行" });
  await user.click(compare);
  const old = workers[1];
  const late = old.pendingReply();
  await user.click(dialog.getByRole("button", { name: "中止" }));
  expect(old.terminate).toHaveBeenCalledOnce();
  expect(dialog.getByRole("status").textContent).toBe("比較を中止しました。");
  await user.click(compare);
  await act(async () => {
    workers[2].reply({
      kind: "rowsCompared",
      comparison: { kind: "missingKey", side: "after" },
    });
    late({
      kind: "rowsCompared",
      comparison: { kind: "rowLimit", side: "before" },
    });
  });
  expect(dialog.getByRole("alert").textContent).toMatch(
    /^比較先.*主キーがありません/,
  );
  expect(dialog.queryByRole("list", { name: "行の差分" })).toBeNull();
  await user.click(compare);
  await act(async () =>
    workers[3].reply({
      kind: "rowsCompared",
      comparison: {
        kind: "compared",
        columns: ["id"],
        keyColumns: [0],
        counts: { added: 0, changed: 0, removed: 0 },
        changes: [],
      },
    }),
  );
  expect(dialog.getByRole("status").textContent).toBe("行に差分がありません。");
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(3);
});

it.each([
  [{ kind: "failed" }, /^行を比較できませんでした/],
  [{ kind: "keyMismatch" }, /^主キーの定義が一致しない/],
  [{ kind: "columnLimit" }, /24列を超える/],
  [{ kind: "incompatibleEncoding" }, /符号化が異なるコピーに不正な文字列/],
  [{ kind: "unavailableTable", side: "before" }, /^比較元.*同名のテーブル/],
  [{ kind: "nullKey", side: "after" }, /^比較先.*主キーに NULL/],
  [{ kind: "duplicateKey", side: "before" }, /^比較元.*同じ主キーの行が複数/],
  [{ kind: "unsupportedColumns", side: "after" }, /^比較先.*仮想の生成列/],
  [{ kind: "unsupportedCollation", side: "before" }, /^比較元.*照合順序/],
  [{ kind: "rowLimit", side: "after" }, /^比較先.*2,000行/],
  [
    { kind: "valueLimit", side: "after" },
    /^比較先.*文字列と BLOB が合計 8 MiB/,
  ],
] satisfies [RowComparisonReply, RegExp][])(
  "行比較を完了できない場合は %j の理由を表示する",
  async (comparison, reason) => {
    const invoke = vi.fn<Window["grove"]["invoke"]>().mockResolvedValue({
      kind: "sqlite",
      before: Uint8Array.of(1).buffer,
      after: Uint8Array.of(2).buffer,
    } satisfies SnapshotPairRead);
    vi.stubGlobal("grove", { invoke });
    render(snapshot());
    opened(workers[0]);
    fireEvent.click(screen.getByRole("button", { name: "行を比較" }));
    const dialog = within(
      screen.getByRole("dialog", { name: "SQLite の行比較" }),
    );
    fireEvent.change(dialog.getByRole("combobox", { name: "比較先" }), {
      target: { value: "after.db" },
    });
    await act(async () =>
      fireEvent.click(dialog.getByRole("button", { name: "比較を実行" })),
    );
    await act(async () =>
      workers[1].reply({ kind: "rowsCompared", comparison }),
    );
    expect(dialog.getByRole("alert").textContent).toMatch(reason);
    expect(dialog.queryByRole("list", { name: "行の差分" })).toBeNull();
    expect(
      dialog.getByRole<HTMLButtonElement>("button", { name: "比較を実行" })
        .disabled,
    ).toBe(false);
  },
);

it("行比較の読み取りでコピーが変わった場合と解析が時間切れになった場合を区別する", async () => {
  vi.useFakeTimers();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({
      kind: "invalid",
      side: "before",
    } satisfies SnapshotPairRead)
    .mockResolvedValueOnce({
      kind: "changed",
      side: "both",
    } satisfies SnapshotPairRead)
    .mockResolvedValueOnce({
      kind: "sqlite",
      before: Uint8Array.of(1).buffer,
      after: Uint8Array.of(2).buffer,
    } satisfies SnapshotPairRead);
  vi.stubGlobal("grove", { invoke });
  render(snapshot());
  opened(workers[0]);
  fireEvent.click(screen.getByRole("button", { name: "行を比較" }));
  const dialog = within(
    screen.getByRole("dialog", { name: "SQLite の行比較" }),
  );
  fireEvent.change(dialog.getByRole("combobox", { name: "比較先" }), {
    target: { value: "after.db" },
  });
  const compare = dialog.getByRole("button", { name: "比較を実行" });
  await act(async () => fireEvent.click(compare));
  expect(workers).toHaveLength(1);
  expect(dialog.getByRole("alert").textContent).toMatch(
    /^比較元.*別の静止コピー/,
  );
  await act(async () => fireEvent.click(compare));
  expect(workers).toHaveLength(1);
  expect(dialog.getByRole("alert").textContent).toMatch(
    /^比較元と比較先.*コピーの作成が完了してから/,
  );
  await act(async () => fireEvent.click(compare));
  const comparison = workers[1];
  await act(() => vi.advanceTimersByTimeAsync(7_999));
  expect(dialog.getByRole("status").textContent).toBe("比較しています…");
  expect(comparison.terminate).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(dialog.getByRole("alert").textContent).toBe(
    "比較が時間内に終わりませんでした。",
  );
  expect(comparison.terminate).toHaveBeenCalledOnce();
  expect(screen.getByRole("cell", { name: "注文" })).toBeDefined();
});

it("行の差分は総数を保持して先頭100行を表示し、省略した件数を知らせる", async () => {
  const invoke = vi.fn<Window["grove"]["invoke"]>().mockResolvedValue({
    kind: "sqlite",
    before: Uint8Array.of(1).buffer,
    after: Uint8Array.of(2).buffer,
  } satisfies SnapshotPairRead);
  vi.stubGlobal("grove", { invoke });
  render(snapshot());
  opened(workers[0]);
  fireEvent.click(screen.getByRole("button", { name: "行を比較" }));
  const dialog = within(
    screen.getByRole("dialog", { name: "SQLite の行比較" }),
  );
  fireEvent.change(dialog.getByRole("combobox", { name: "比較先" }), {
    target: { value: "after.db" },
  });
  await act(async () =>
    fireEvent.click(dialog.getByRole("button", { name: "比較を実行" })),
  );
  await act(async () =>
    workers[1].reply({
      kind: "rowsCompared",
      comparison: {
        kind: "compared",
        columns: ["id"],
        keyColumns: [0],
        counts: { added: 103, changed: 0, removed: 0 },
        changes: Array.from({ length: 100 }, (_, index) => ({
          kind: "added",
          before: null,
          after: [{ type: "integer", value: String(index + 1) }],
          changedColumns: [],
        })),
      },
    }),
  );
  expect(dialog.getByText("追加 103 行・変更 0 行・削除 0 行")).toBeDefined();
  expect(dialog.getByText("差分 3 行の表示を省略しています。")).toBeDefined();
  const list = within(dialog.getByRole("list", { name: "行の差分" }));
  expect(list.getAllByRole("listitem")).toHaveLength(100);
});

it("行を表示できる場合は実行計画がなくても行を保持し、絞り込み後の計画に切り替わる", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [worker] = workers;
  opened(worker);
  await user.click(screen.getByText("行の実行計画"));
  expect(
    screen.getByText("行は取得できましたが、実行計画を表示できません。"),
  ).toBeDefined();
  expect(screen.getByRole("cell", { name: "注文" })).toBeDefined();
  await user.click(screen.getByText("行を絞り込む"));
  await user.type(screen.getByRole("textbox", { name: "値" }), "確定");
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  expect(screen.queryByText("行の実行計画")).toBeNull();
  worker.reply({
    kind: "table",
    table: {
      ...preview(["確定"]),
      plan: [
        {
          id: 3,
          parent: 0,
          detail: "SEARCH snapshot_row USING INDEX label\u2028index",
        },
        { id: 6, parent: 3, detail: "SCAN filter" },
        { id: 7, parent: 0, detail: "USE TEMP B-TREE FOR ORDER BY" },
      ],
    },
  });
  await user.click(screen.getByText("行の実行計画"));
  expect(
    screen.getByText(/表示用の SELECT に対する SQLite の計画/),
  ).toBeDefined();
  const search = screen.getByText(
    '"SEARCH snapshot_row USING INDEX label\\u{2028}index"',
  );
  const group = search.closest("li");
  if (!group) throw Error("実行計画の親ステップがありません。");
  expect(within(group).getByText("SCAN filter")).toBeDefined();
  expect(within(group).queryByText("USE TEMP B-TREE FOR ORDER BY")).toBeNull();
  expect(screen.getByText("USE TEMP B-TREE FOR ORDER BY")).toBeDefined();
  expect(screen.getByRole("cell", { name: "確定" })).toBeDefined();
});

it("NULL の絞り込みを解除すると全行に戻り、別の型の条件を続けて指定できる", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [worker] = workers;
  const all = {
    ...preview(
      ["保留", null],
      ["記録", "NULL"],
      ["添付", { bytes: 9 }],
      ["表示用", "a\0b"],
      ["不正", { kind: "invalidText" }],
    ),
    columns: ["注文", "備考"],
    omittedColumns: true,
    moreRows: true,
  };
  opened(worker, all);
  expect(screen.getByText("一部の列を省略しています。")).toBeDefined();
  expect(screen.getByText(/続く行は省略/)).toBeDefined();
  expect(screen.getByRole("cell", { name: "BLOB (9 B)" })).toBeDefined();
  expect(screen.getByRole("cell", { name: "a\\0b" })).toBeDefined();
  expect(
    screen.getByRole("cell", { name: "不正な符号化の文字列" }),
  ).toBeDefined();
  await user.click(screen.getByText("行を絞り込む"));
  const column = screen.getByRole("combobox", { name: "列" });
  const type = screen.getByRole("combobox", { name: "型" });
  await user.selectOptions(column, "備考");
  await user.selectOptions(type, "NULL");
  expect(screen.queryByRole("textbox", { name: "値" })).toBeNull();
  const apply = screen.getByRole("button", { name: "絞り込む" });
  const clear = screen.getByRole("button", { name: "解除" });
  await user.click(apply);
  expect(worker.postMessage).toHaveBeenLastCalledWith(
    {
      kind: "filter",
      index: 0,
      filter: { column: 1, type: "null" },
    },
    [],
  );
  await user.click(apply);
  await user.click(clear);
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  worker.reply({
    kind: "table",
    table: { ...all, rows: [["保留", null]], moreRows: true },
  });
  expect(screen.getByText("備考 IS NULL")).toBeDefined();
  expect(screen.getByText(/続く一致行は省略/)).toBeDefined();
  expect(screen.queryByRole("cell", { name: "記録" })).toBeNull();
  await user.click(clear);
  expect(worker.postMessage).toHaveBeenLastCalledWith(
    {
      kind: "filter",
      index: 0,
      filter: undefined,
    },
    [],
  );
  worker.reply({ kind: "table", table: all });
  expect(screen.getByRole("cell", { name: "記録" })).toBeDefined();
  expect(screen.queryByText("備考 IS NULL")).toBeNull();
  expect(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "型" }).value,
  ).toBe("text");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "値" }).value,
  ).toBe("");
});

it("改行を含む文字列は JSON で指定し、改行を変えずに照合へ渡す", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [worker] = workers;
  opened(worker);
  await user.click(screen.getByText("行を絞り込む"));
  const field = screen.getByRole("textbox", { name: "値" });
  const apply = screen.getByRole("button", { name: "絞り込む" });
  fireEvent.change(field, { target: { value: "上段\n下段" } });
  await user.click(apply);
  expect(screen.getByRole("alert").textContent).toMatch(/改行を含む値は JSON/);
  expect(worker.postMessage).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("checkbox", { name: "JSON 文字列" }));
  fireEvent.change(field, { target: { value: '"閉じていない' } });
  await user.click(apply);
  expect(screen.getByRole("alert").textContent).toBe(
    "JSON 文字列を入力してください。",
  );
  fireEvent.change(field, { target: { value: '"\\ud800"' } });
  await user.click(apply);
  expect(screen.getByRole("alert").textContent).toMatch(
    /SQLite で照合できる文字列/,
  );
  expect(worker.postMessage).toHaveBeenCalledOnce();
  const source = "上段\r\n下段";
  fireEvent.change(field, { target: { value: JSON.stringify(source) } });
  await user.click(apply);
  expect(worker.postMessage).toHaveBeenLastCalledWith(
    {
      kind: "filter",
      index: 0,
      filter: { column: 0, type: "text", value: source },
    },
    [],
  );
});

it.each([
  [
    "整数 (INTEGER)",
    "9223372036854775808",
    /64 ビットの符号付き整数/,
    "-9223372036854775808",
    "integer",
  ],
  ["実数 (REAL)", "NaN", /SQLite の実数/, ".125", "real"],
] as const)(
  "型 %s の範囲外の値では読み込まず、訂正後に照合する",
  async (option, invalid, message, valid, type) => {
    const user = userEvent.setup();
    render(snapshot());
    const [worker] = workers;
    opened(worker);
    await user.click(screen.getByText("行を絞り込む"));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "型" }),
      option,
    );
    const field = screen.getByRole("textbox", { name: "値" });
    fireEvent.change(field, { target: { value: invalid } });
    const apply = screen.getByRole("button", { name: "絞り込む" });
    await user.click(apply);
    expect(screen.getByRole("alert").textContent).toMatch(message);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    fireEvent.change(field, { target: { value: valid } });
    await user.click(apply);
    expect(worker.postMessage).toHaveBeenLastCalledWith(
      {
        kind: "filter",
        index: 0,
        filter: { column: 0, type, value: valid },
      },
      [],
    );
  },
);

it("絞り込み中に別のテーブルを選んだら古い読み取りを中止する", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [first] = workers;
  opened(first);
  await user.click(screen.getByText("行を絞り込む"));
  fireEvent.change(screen.getByRole("textbox", { name: "値" }), {
    target: { value: "注文" },
  });
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  const stale = first.pendingReply();
  await user.selectOptions(tablePicker(), "items");
  expect(first.terminate).toHaveBeenCalledOnce();
  expect(workers).toHaveLength(2);
  const next = workers[1];
  expect(next.postMessage).toHaveBeenCalledWith(
    { kind: "open", bytes: expect.any(ArrayBuffer), preferredTable: "items" },
    [expect.any(ArrayBuffer)],
  );
  stale({ kind: "table", table: preview(["古い絞り込み結果"]) });
  expect(tableRows()).toBeNull();
  opened(next, preview(["商品"]), tableNames, 1);
  expect(screen.getByRole("cell", { name: "商品" })).toBeDefined();
  expect(screen.queryByText("古い絞り込み結果")).toBeNull();
});

it.each(["open", "filter"] as const)(
  "読み取り %s の中止を表示し、中止後に古い行を表示しない",
  async (kind) => {
    const user = userEvent.setup();
    render(snapshot());
    const [worker] = workers;
    if (kind === "filter") {
      opened(worker);
      await user.click(screen.getByText("行を絞り込む"));
      await user.click(screen.getByRole("button", { name: "絞り込む" }));
    }
    const stale = worker.pendingReply();
    await user.click(screen.getByRole("button", { name: "中止" }));
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe(
      kind === "open" ? "読み込みを中止しました。" : "絞り込みを中止しました。",
    );
    stale({ kind: "table", table: preview(["中止した結果"]) });
    expect(tableRows()).toBeNull();
  },
);
it("別のテーブルを続けて選ぶと、先に選んだ行は表示せず、最後に選んだテーブルを表示する", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [worker] = workers;
  opened(worker);

  await user.selectOptions(tablePicker(), "items");
  await user.selectOptions(tablePicker(), "products");
  worker.reply({ kind: "table", table: preview(["途中の商品明細"]) });
  expect(screen.queryByRole("cell", { name: "途中の商品明細" })).toBeNull();
  expect(screen.getByText("読み込み中…")).toBeTruthy();

  worker.reply({ kind: "table", table: preview(["最後に選んだ商品"]) });
  expect(screen.getByRole("cell", { name: "最後に選んだ商品" })).toBeTruthy();
  expect((tablePicker() as HTMLSelectElement).selectedOptions[0].label).toBe(
    "products",
  );
});

it("コピーを再読み込みすると、並び順が変わっても同じテーブル名を選び、古い版の行を表示しない", async () => {
  const user = userEvent.setup();
  const onReload = vi.fn();
  const original = new ArrayBuffer(8);
  const view = render(snapshot({ bytes: original, onReload }));
  const [oldWorker] = workers;
  opened(oldWorker);
  await user.selectOptions(tablePicker(), "items");
  const oldReply = oldWorker.pendingReply();

  oldWorker.reply({ kind: "table", table: preview(["旧版の明細"]) });
  await user.click(screen.getByRole("button", { name: "再読み込み" }));
  expect(onReload).toHaveBeenCalledOnce();
  view.rerender(snapshot({ bytes: original, onReload, readingSource: true }));
  await user.click(screen.getByRole("button", { name: "コピーを読み込み中…" }));
  expect(onReload).toHaveBeenCalledOnce();

  const replacement = new ArrayBuffer(16);
  view.rerender(snapshot({ bytes: replacement, onReload }));
  expect(tableRows()).toBeNull();
  expect(screen.getByText("テーブル一覧を再読み込み中…")).toBeTruthy();
  expect(oldWorker.terminate).toHaveBeenCalledOnce();
  const newWorker = workers[1];
  expect(newWorker.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "open",
      preferredTable: "items",
      bytes: replacement,
    }),
    [expect.any(ArrayBuffer)],
  );
  opened(
    newWorker,
    preview(["新版の明細"]),
    ["adjustments", "orders", "items"],
    2,
  );
  oldReply({ kind: "failed" });
  expect(screen.getByRole("cell", { name: "新版の明細" })).toBeTruthy();
  expect(screen.queryByRole("cell", { name: "旧版の明細" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("絞り込みだけ失敗したときは古い行を隠し、入力を直して絞り込み直せる", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [worker] = workers;
  opened(worker, preview(["最初の注文"], ["取消済み"]));
  await user.click(screen.getByText("行を絞り込む"));
  const value = screen.getByRole("textbox", { name: "値" });
  await user.type(value, "見つけたい注文");
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  expect(tableRows()).toBeNull();
  expect(screen.getByText("絞り込み中…")).toBeTruthy();

  worker.reply({ kind: "table", table: null });
  expect(screen.getByRole("alert").textContent).toBe(
    "この条件で絞り込めませんでした。",
  );
  expect(tableRows()).toBeNull();
  expect((value as HTMLTextAreaElement).value).toBe("見つけたい注文");

  await user.clear(value);
  await user.type(value, "最初の注文");
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  expect(worker.postMessage).toHaveBeenLastCalledWith(
    {
      kind: "filter",
      index: 0,
      filter: { column: 0, type: "text", value: "最初の注文" },
    },
    [],
  );
  worker.reply({ kind: "table", table: preview(["最初の注文"]) });
  expect(screen.getByRole("cell", { name: "最初の注文" })).toBeTruthy();
  expect(screen.queryByRole("cell", { name: "取消済み" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("JSON 文字列の入力欄に数値だけを入れると、読み取りを開始せず訂正を促す", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [worker] = workers;
  opened(worker);
  await user.click(screen.getByText("行を絞り込む"));
  await user.click(screen.getByRole("checkbox", { name: "JSON 文字列" }));
  const value = screen.getByRole("textbox", { name: "値" });
  await user.type(value, "42");
  await user.click(screen.getByRole("button", { name: "絞り込む" }));

  expect(screen.getByRole("alert").textContent).toBe(
    "JSON 文字列を入力してください。",
  );
  expect(worker.postMessage).toHaveBeenCalledOnce();
  expect(screen.getByRole("cell", { name: "注文" })).toBeTruthy();

  await user.clear(value);
  await user.type(value, '"42"');
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  expect(worker.postMessage).toHaveBeenLastCalledWith(
    {
      kind: "filter",
      index: 0,
      filter: { column: 0, type: "text", value: "42" },
    },
    [],
  );
});

it("条件の表示を省略する場合も文字を壊さず、照合には入力全体を使う", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [worker] = workers;
  opened(worker);

  await user.click(screen.getByText("行を絞り込む"));
  const prefix = "a".repeat(79);
  const fullText = `${prefix}📦完了`;
  await user.type(screen.getByRole("textbox", { name: "値" }), fullText);
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  expect(worker.postMessage).toHaveBeenLastCalledWith(
    {
      kind: "filter",
      index: 0,
      filter: { column: 0, type: "text", value: fullText },
    },
    [],
  );
  worker.reply({ kind: "table", table: preview() });
  expect(screen.getByText(`label = 文字列 (TEXT) "${prefix}"…`)).toBeTruthy();
  expect(screen.getByText("一致する行がありません。")).toBeTruthy();
});

it("テーブルがないコピーと、一覧にあるテーブルを読めないコピーを区別する", async () => {
  const user = userEvent.setup();
  const view = render(snapshot());
  opened(workers[0], preview(), []);
  expect(screen.getByText("表示できるテーブルがありません。")).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "テーブル" })).toBeNull();

  view.rerender(snapshot());
  opened(workers[1]);
  await user.selectOptions(tablePicker(), "items");
  workers[1].reply({ kind: "table", table: null });
  expect(screen.getByRole("alert").textContent).toBe(
    "このテーブルを読み込めませんでした。",
  );
  expect(tableRows()).toBeNull();
  await user.selectOptions(tablePicker(), "products");
  workers[1].reply({ kind: "table", table: preview(["確認できる商品"]) });
  expect(screen.getByRole("cell", { name: "確認できる商品" })).toBeTruthy();
});

it("比較先が読み取り中に一覧から消えたら、以前の結果を表示せず選び直せる", async () => {
  const user = userEvent.setup();
  const pending = deferred<SnapshotPairRead>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ kind: "unsafe", side: "before" });
  vi.stubGlobal("grove", { invoke });
  const bytes = new ArrayBuffer(8);
  const view = render(
    snapshot({
      bytes,
      projectFiles: ["orders.sqlite", "removed.db", "stay.sqlite"],
    }),
  );
  opened(workers[0]);
  await user.click(screen.getByRole("button", { name: "スキーマを比較" }));
  const dialog = within(
    screen.getByRole("dialog", { name: "SQLite のスキーマ比較" }),
  );
  const target = dialog.getByRole("combobox", { name: "比較先" });
  const compare = dialog.getByRole("button", { name: "比較を実行" });
  await user.selectOptions(target, "removed.db");
  await user.click(compare);
  expect(dialog.getByText("スキーマを比較しています…")).toBeTruthy();

  view.rerender(
    snapshot({ bytes, projectFiles: ["orders.sqlite", "stay.sqlite"] }),
  );
  await act(async () => {
    pending.resolve({ kind: "changed", side: "after" });
  });
  expect(dialog.getByRole("alert").textContent).toMatch(
    /removed\.db.*比較先を選び直してください/,
  );
  expect((target as HTMLSelectElement).value).toBe("");
  expect((compare as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("cell", { name: "注文" })).toBeTruthy();

  await user.selectOptions(target, "stay.sqlite");
  await user.click(compare);
  expect(invoke).toHaveBeenLastCalledWith(
    "sqliteSnapshotPair",
    "orders-session",
    "orders.sqlite",
    "stay.sqlite",
  );
  expect(dialog.getByRole("alert").textContent).toMatch(
    /^比較元.*静止コピーを選び直してください/,
  );
});

it("絞り込んで転置した2番目の行の参照先を開き、元のボタンに戻る", async () => {
  const user = userEvent.setup();
  const rendered = render(snapshot());
  const [browser] = workers;
  const pendingOrders = preview(["未処理", "商品1"], ["未処理", "商品3"]);
  const table = {
    ...pendingOrders,
    columns: ["状態", "商品"],
    foreignKeys: {
      outgoing: {
        keys: [
          {
            table: { kind: "listed", index: 2 },
            columns: [{ from: "商品", to: "id" }],
            moreColumns: false,
            referencesPrimaryKey: false,
          },
        ],
        more: false,
      },
      incoming: { keys: [], more: false },
    } satisfies SnapshotTablePreview["foreignKeys"],
  };
  opened(browser, { ...table, rows: [["処理済み", "商品2"], ...table.rows] });
  await user.click(screen.getByText("行を絞り込む"));
  await user.type(screen.getByRole("textbox", { name: "値" }), "未処理");
  await user.click(screen.getByRole("button", { name: "絞り込む" }));
  browser.reply({ kind: "table", table });
  await user.click(screen.getByRole("button", { name: "行と列を入れ替える" }));

  const header = screen.getByRole("columnheader", { name: "表示行 2" });
  const opener = within(header).getByRole("button", {
    name: "参照先の行",
    description: "表示行 2",
  });
  opener.focus();
  await user.keyboard("[Enter]");
  expect(workers[1].postMessage).toHaveBeenCalledExactlyOnceWith(
    {
      kind: "findParentRow",
      bytes: expect.any(ArrayBuffer),
      tableIndex: 0,
      rowIndex: 1,
      keyIndex: 0,
      filter: { column: 0, type: "text", value: "未処理" },
    },
    [expect.any(ArrayBuffer)],
  );
  workers[1].reply({
    kind: "parentRow",
    result: { kind: "found", table: preview(["商品3の詳細"]) },
  });
  const dialog = within(screen.getByRole("dialog", { name: "参照先の行" }));
  expect(dialog.getByRole("cell", { name: "商品3の詳細" })).toBeDefined();
  await user.click(dialog.getByRole("button", { name: "子行に戻る" }));
  expect(document.activeElement).toBe(opener);
  expect(screen.getByRole("columnheader", { name: "表示行 2" })).toBe(header);

  await user.click(opener);
  const oldParent = workers[2].pendingReply();
  rendered.rerender(snapshot({ bytes: new ArrayBuffer(16) }));
  expect(screen.queryByRole("dialog", { name: "参照先の行" })).toBeNull();
  opened(workers[3], { ...table, rows: [["処理済み", "更新後の商品"]] });
  oldParent({
    kind: "parentRow",
    result: { kind: "found", table: preview(["古い商品"]) },
  });
  expect(screen.queryByRole("dialog", { name: "参照先の行" })).toBeNull();
  expect(screen.getByRole("cell", { name: "更新後の商品" })).toBeDefined();
  expect(screen.queryByRole("cell", { name: "古い商品" })).toBeNull();
});

it("親行の候補を変更すると、遅れて届いた別の外部キーの行を表示しない", async () => {
  const user = userEvent.setup();
  render(snapshot());
  opened(workers[0], {
    ...preview(["注文の明細"]),
    foreignKeys: {
      outgoing: {
        keys: [
          {
            table: { kind: "listed", index: 1 },
            columns: [{ from: "supplier_id", to: "id" }],
            moreColumns: false,
            referencesPrimaryKey: false,
          },
          {
            table: { kind: "listed", index: 2 },
            columns: [{ from: "product_id", to: "id" }],
            moreColumns: false,
            referencesPrimaryKey: false,
          },
        ],
        more: false,
      },
      incoming: { keys: [], more: false },
    },
  });
  const opener = screen.getByRole("button", { name: "参照先の行" });
  await user.click(opener);
  const dialog = within(screen.getByRole("dialog", { name: "参照先の行" }));
  const first = workers[1];
  const oldReply = first.pendingReply();
  await user.selectOptions(
    dialog.getByRole("combobox", { name: "外部キー" }),
    "products (product_id → id)",
  );
  workers[2].reply({ kind: "parentRow", result: { kind: "orphaned" } });
  oldReply({
    kind: "parentRow",
    result: { kind: "found", table: preview(["別の参照先"]) },
  });

  expect(first.terminate).toHaveBeenCalledOnce();
  expect(dialog.getByText("一致する親行がありません。")).toBeTruthy();
  expect(dialog.queryByRole("cell")).toBeNull();
  await user.click(dialog.getByRole("button", { name: "子行に戻る" }));
  expect(document.activeElement).toBe(opener);
  expect(screen.getByRole("cell", { name: "注文の明細" })).toBeTruthy();
});

it("複合キーが指す親行と省略情報を表示し、親行がなければ別の子行を選び直せる", async () => {
  const user = userEvent.setup();
  render(snapshot());
  opened(workers[0], {
    ...preview(["紐付け済み"], ["未登録"]),
    foreignKeys: {
      outgoing: {
        keys: [
          {
            table: { kind: "listed", index: 1 },
            columns: [{ from: "part,slot", to: null }],
            moreColumns: true,
            referencesPrimaryKey: true,
          },
        ],
        more: true,
      },
      incoming: { keys: [], more: false },
    },
  });
  const [first, second] = screen.getAllByRole("button", { name: "参照先の行" });
  await user.click(first);
  const dialog = () =>
    within(screen.getByRole("dialog", { name: "参照先の行" }));
  expect(dialog().getByText('items ("part,slot" → 主キー, …)')).toBeDefined();
  expect(dialog().getByText(/続く外部キーは省略しています/)).toBeDefined();
  expect(workers[1].postMessage).toHaveBeenCalledWith(
    {
      kind: "findParentRow",
      bytes: expect.any(ArrayBuffer),
      tableIndex: 0,
      rowIndex: 0,
      keyIndex: 0,
      filter: undefined,
    },
    [expect.any(ArrayBuffer)],
  );
  workers[1].reply({
    kind: "parentRow",
    result: {
      kind: "found",
      table: {
        ...preview(["関連する商品"]),
        omittedColumns: true,
        plan: [
          { id: 2, parent: 0, detail: "CO-ROUTINE source_key" },
          { id: 5, parent: 2, detail: "SCAN snapshot_row" },
          {
            id: 7,
            parent: 0,
            detail: "SEARCH parent_row USING INTEGER PRIMARY KEY (rowid=?)",
          },
        ],
      },
    },
  });
  expect(dialog().getByRole("cell", { name: "関連する商品" })).toBeDefined();
  expect(dialog().getByText("一部の列を省略しています。")).toBeDefined();
  await user.click(dialog().getByText("行の実行計画"));
  expect(
    dialog().getByText(
      "snapshot_row は子テーブル、parent_row は親テーブルの別名です。",
    ),
  ).toBeDefined();
  expect(dialog().getByText("SCAN snapshot_row")).toBeDefined();
  expect(
    dialog().getByText("SEARCH parent_row USING INTEGER PRIMARY KEY (rowid=?)"),
  ).toBeDefined();
  await user.click(dialog().getByRole("button", { name: "子行に戻る" }));
  await user.click(second);
  expect(workers[2].postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "findParentRow", rowIndex: 1 }),
    [expect.any(ArrayBuffer)],
  );
  workers[2].reply({ kind: "parentRow", result: { kind: "nullKey" } });
  expect(dialog().getByRole("status").textContent).toContain("外部キーに NULL");
  expect(dialog().queryByRole("table")).toBeNull();
});

it("コピーを開く時間を過ぎても古い結果は出さず、別のコピーは読み込める", async () => {
  vi.useFakeTimers();
  const view = render(snapshot());
  const [worker] = workers;
  const lateReply = worker.pendingReply();
  await act(async () => vi.advanceTimersByTimeAsync(8_000));
  expect(screen.getByRole("alert").textContent).toBe(
    "読み込みが時間内に終わりませんでした。",
  );
  expect(worker.terminate).toHaveBeenCalledOnce();

  view.rerender(snapshot({ path: "replacement.db" }));
  opened(workers[1], preview(["別のコピーの行"]));
  lateReply({ kind: "failed" });
  expect(screen.getByRole("cell", { name: "別のコピーの行" })).toBeTruthy();
  expect(tableRows()).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("外部キー一覧は一覧外と欠落した参照先を区別し、開ける参照先へ移動できる", async () => {
  const user = userEvent.setup();
  render(snapshot());
  const [worker] = workers;
  worker.reply({
    kind: "opened",
    catalog: {
      names: tableNames.map((label) => ({ label, id: label })),
      moreTables: true,
    },
    selected: 0,
    table: {
      ...preview(["注文"]),
      omittedColumns: true,
      foreignKeys: {
        outgoing: {
          keys: [
            {
              table: { kind: "listed", index: 1 },
              columns: [{ from: "item", to: "id" }],
              moreColumns: true,
              referencesPrimaryKey: true,
            },
            {
              table: { kind: "self" },
              columns: [{ from: "previous", to: "id" }],
              moreColumns: false,
              referencesPrimaryKey: false,
            },
            {
              table: { kind: "missing", label: "retired" },
              columns: [{ from: "old_id", to: null }],
              moreColumns: false,
              referencesPrimaryKey: true,
            },
            {
              table: { kind: "omitted", label: "warehouses" },
              columns: [{ from: "warehouse", to: "id" }],
              moreColumns: false,
              referencesPrimaryKey: false,
            },
            {
              table: { kind: "unsupported", label: "supplier_view" },
              columns: [{ from: "supplier", to: "id" }],
              moreColumns: false,
              referencesPrimaryKey: false,
            },
          ],
          more: true,
        },
        incoming: { keys: [], more: false },
      },
    },
  });
  await user.click(screen.getByText("外部キー", { exact: true }));
  const references = within(
    await screen.findByRole("region", { name: "参照先" }),
  );
  expect(references.getByText("（自己参照）")).toBeTruthy();
  expect(
    references.getByText("（コピー内にテーブルがありません）"),
  ).toBeTruthy();
  expect(references.getByText("（テーブル一覧の上限で省略）")).toBeTruthy();
  expect(references.getByText("（閲覧対象外）")).toBeTruthy();
  expect(
    references.getByText("参照先の主キー列を特定できません。"),
  ).toBeTruthy();
  expect(
    references.getByText("参照先の主キー順で表示しています。"),
  ).toBeTruthy();
  expect(references.getByText("一部の列の組を省略しています。")).toBeTruthy();
  expect(references.getByText("一部の外部キーを省略しています。")).toBeTruthy();
  expect(screen.getByText("一部の列を省略しています。")).toBeTruthy();
  expect(screen.getByText("一部のテーブルを省略しています。")).toBeTruthy();
  expect(
    screen.getByText("テーブル一覧の範囲で参照元を探します。"),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "参照元" })).getByText(
      "該当する宣言はありません。",
    ),
  ).toBeTruthy();

  await user.click(references.getByRole("button", { name: "itemsを開く" }));
  worker.reply({
    kind: "table",
    table: { ...preview(["参照先の明細"]), foreignKeys: null },
  });
  expect(screen.getByRole("cell", { name: "参照先の明細" })).toBeTruthy();
  expect(document.activeElement).toBe(tablePicker());
  expect(screen.getByRole("alert").textContent).toBe(
    "外部キーを読み込めませんでした。",
  );
});

it("比較用の読み取りが失敗しても閲覧中のコピーを保ち、再試行で最新の差分を選べる", async () => {
  const user = userEvent.setup();
  const before = new ArrayBuffer(8);
  const after = new ArrayBuffer(16);
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({ kind: "sqlite", before, after }),
  });
  render(
    snapshot({
      projectFiles: ["orders.sqlite", "next version.DB", "notes.md"],
    }),
  );
  const [previewWorker] = workers;
  opened(previewWorker);
  await user.click(screen.getByRole("button", { name: "スキーマを比較" }));
  const dialog = within(
    screen.getByRole("dialog", { name: "SQLite のスキーマ比較" }),
  );
  const target = dialog.getByRole("combobox", { name: "比較先" });
  const compare = dialog.getByRole("button", { name: "比較を実行" });
  expect(
    dialog.getAllByRole("option").map(({ textContent }) => textContent),
  ).toEqual(["静止コピーを選択", '"next\\u{20}version.DB"']);
  await user.selectOptions(target, "next version.DB");
  await user.click(compare);
  const first = workers[1];
  act(() => first.onerror?.());
  expect((await dialog.findByRole("alert")).textContent).toBe(
    "スキーマを比較できませんでした。",
  );
  expect(first.terminate).toHaveBeenCalledOnce();
  expect(previewWorker.terminate).not.toHaveBeenCalled();

  await user.click(compare);
  workers[2].reply({
    kind: "schemaCompared",
    comparison: {
      kind: "compared",
      changes: [
        {
          kind: "changed",
          type: "table",
          name: "orders",
          before: "CREATE TABLE orders (id)",
          after: "CREATE TABLE orders (id, total)",
        },
        {
          kind: "added",
          type: "view",
          name: "open orders",
          before: null,
          after: 'CREATE VIEW "open orders" AS SELECT id FROM orders',
        },
      ],
    },
  });
  const changes = within(
    await dialog.findByRole("list", { name: "スキーマの差分" }),
  );
  await user.click(
    changes.getByRole("button", { name: /追加\s*ビュー.*open/ }),
  );
  expect(
    within(dialog.getByRole("region", { name: "比較元の定義" })).getByText(
      "定義なし",
    ),
  ).toBeTruthy();
  expect(
    within(dialog.getByRole("region", { name: "比較先の定義" })).getByText(
      'CREATE VIEW "open orders" AS SELECT id FROM orders',
    ),
  ).toBeTruthy();
  await user.click(dialog.getByText("閉じる", { selector: "button" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("cell", { name: "注文" })).toBeTruthy();
});

it("行の詳細を表示中に静止コピーを取り直すと以前の行を閉じ、同じ位置の別行を開かない", async () => {
  const user = userEvent.setup();
  const bytes = new ArrayBuffer(8);
  const rendered = render(snapshot({ bytes }));
  opened(workers[0], preview(["前の注文"]));
  const details = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "行の詳細" });
  await user.click(details());
  expect(screen.getByRole("dialog", { name: "行の詳細" })).toBeTruthy();
  expect(workers[1].postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ tableIndex: 0, rowIndex: 0 }),
    [expect.any(ArrayBuffer)],
  );
  rendered.rerender(snapshot({ bytes, readingSource: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(workers[1].terminate).toHaveBeenCalled();
  expect(details().disabled).toBe(true);
  rendered.rerender(snapshot());
  opened(workers[2], preview(["次の注文"]));
  expect(screen.getByText("次の注文")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(details().disabled).toBe(false);
});

it("表示行がないときは詳細を開けない", () => {
  render(snapshot());
  opened(workers[0], preview());
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "行の詳細" })
      .disabled,
  ).toBe(true);
});
