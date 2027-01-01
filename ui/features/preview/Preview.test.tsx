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
import { afterEach, it, expect, vi } from "vitest";
import { Parser } from "marked";
import Preview from "./Preview.tsx";
import type { QueryResponse } from "./queryResult.ts";

const workers = vi.hoisted(() => {
  const instances: QueryWorker[] = [];
  class QueryWorker {
    onmessage?: (event: { data: QueryResponse }) => void;
    onerror?: (event: { message: string }) => void;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() {
      instances.push(this);
    }
  }
  return { instances, QueryWorker };
});
vi.mock("./query.worker.ts?worker", () => ({ default: workers.QueryWorker }));

afterEach(() => {
  cleanup();
  workers.instances.length = 0;
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.removeItem("grove.markdownPreview.textSize");
});

it("Markdown の変換に失敗しても画面を維持し、次の文書を表示できる", () => {
  vi.spyOn(Parser, "parse").mockImplementationOnce(() => {
    throw new RangeError();
  });
  const view = render(<Preview sql={false} text="変換できない文書" />);
  expect(screen.getByText("Markdown を表示できませんでした。")).toBeTruthy();
  view.rerender(<Preview sql={false} text="# 別の文書" />);
  expect(screen.getByRole("heading", { name: "別の文書" })).toBeTruthy();
});

it.each(["13", "16.5", '"28"', "null", "{"])(
  "保存済みの文字サイズ %s が不正なときは既定の14 pxで表示する",
  (stored) => {
    localStorage.setItem("grove.markdownPreview.textSize", stored);
    render(<Preview sql={false} text="本文" />);
    const size = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "文字サイズ",
    });
    expect(size.value).toBe("14");
    expect(Array.from(size.options, (option) => option.value)).toEqual([
      "12",
      "14",
      "16",
      "18",
      "20",
      "24",
      "28",
    ]);
    expect(screen.getByText("本文").parentElement?.style.fontSize).toBe("14px");
  },
);

it("選択肢にない値を受け取っても表示中と保存済みの文字サイズを保つ", () => {
  localStorage.setItem("grove.markdownPreview.textSize", "24");
  render(<Preview sql={false} text="本文" />);
  const size = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "文字サイズ",
  });
  expect(size.value).toBe("24");
  fireEvent.change(size, { target: { value: "18" } });
  expect(screen.getByText("本文").parentElement?.style.fontSize).toBe("18px");
  expect(localStorage.getItem("grove.markdownPreview.textSize")).toBe("18");
  fireEvent.change(size, { target: { value: "24" } });
  fireEvent.change(size, { target: { value: "50" } });
  expect(size.value).toBe("24");
  expect(screen.getByText("本文").parentElement?.style.fontSize).toBe("24px");
  expect(localStorage.getItem("grove.markdownPreview.textSize")).toBe("24");
});

it("SQL の照会結果を列名と行で表示し、同名の列や重複する行を消さない", () => {
  const sql = "SELECT 1 AS value, 2 AS value UNION ALL SELECT 1, 2;";
  localStorage.setItem("grove.markdownPreview.textSize", "28");
  render(<Preview sql text={sql} />);
  expect(screen.getByText("実行中…")).toBeDefined();
  expect(screen.queryByRole("combobox", { name: "文字サイズ" })).toBeNull();
  const [worker] = workers.instances;
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    source: sql,
    english: false,
  });
  act(() =>
    worker.onmessage?.({
      data: {
        tables: [
          {
            columns: ["value", "value"],
            rows: [
              ["1", "2"],
              ["1", "2"],
            ],
          },
          { columns: ["count"], rows: [["0"]] },
        ],
      },
    }),
  );
  const [result, count] = screen.getAllByRole("table");
  expect(
    within(result)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["行", "value", "value"]);
  expect(
    within(result)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole("cell")
          .map((cell) => cell.textContent),
      ),
  ).toEqual([
    ["1", "2"],
    ["1", "2"],
  ]);
  expect(within(count).getByRole("cell").textContent).toBe("0");
  expect(screen.queryByText("実行中…")).toBeNull();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("結果表のない SQL とワーカーの失敗を区別する", () => {
  const view = render(<Preview sql text="CREATE TABLE orders (id INTEGER);" />);
  act(() => workers.instances[0].onmessage?.({ data: { tables: [] } }));
  expect(screen.getByText("実行完了")).toBeDefined();
  expect(screen.queryByRole("table")).toBeNull();
  view.rerender(<Preview sql text="SELECT * FROM orders;" />);
  const next = workers.instances[1];
  act(() => next.onerror?.({ message: "Worker unavailable" }));
  expect(screen.getByText("Worker unavailable")).toBeDefined();
  expect(screen.queryByText("実行完了")).toBeNull();
  expect(next.terminate).toHaveBeenCalledOnce();
});

it("SQL が応答しないときは5秒で停止し、文書を閉じた後は待機を残さない", () => {
  vi.useFakeTimers();
  const view = render(<Preview sql text="SELECT 1;" />);
  act(() => vi.advanceTimersByTime(4_999));
  expect(screen.getByText("実行中…")).toBeDefined();
  const [worker] = workers.instances;
  expect(worker.terminate).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(
    screen.getByText("実行時間が5秒を超えたため停止しました。"),
  ).toBeDefined();
  expect(worker.terminate).toHaveBeenCalledOnce();
  view.rerender(<Preview sql text="SELECT 2;" />);
  view.unmount();
  act(() => vi.advanceTimersByTime(5_000));
  expect(workers.instances[1].terminate).toHaveBeenCalledOnce();
});

it("結果セットで同じ値の二つ目の点を選び、対応する二番目の行へ移動する", async () => {
  const user = userEvent.setup();
  render(<Preview sql text="SELECT 3 AS score UNION ALL SELECT 3;" />);
  act(() =>
    workers.instances[0].onmessage?.({
      data: { tables: [{ columns: ["score"], rows: [[3n], [3n]] }] },
    }),
  );
  const table = screen.getByRole("table");
  await user.click(screen.getByRole("button", { name: "グラフを表示" }));
  const rows = screen.getByRole("combobox", { name: "グラフ上の行" });
  await user.selectOptions(rows, "1");
  await user.click(screen.getByRole("button", { name: "結果行へ移動" }));
  expect(document.activeElement).toBe(within(table).getAllByRole("row")[2]);
});

it("結果を転置してもグラフで選んだ元の行を保ち、対応する列見出しへ移動する", async () => {
  const user = userEvent.setup();
  render(<Preview sql text="SELECT day, amount FROM costs;" />);
  act(() =>
    workers.instances[0].onmessage?.({
      data: {
        tables: [
          {
            columns: ["day", "amount"],
            rows: [
              [3n, 4n],
              [3n, null],
              [3n, 4n],
            ],
          },
          { columns: ["count"], rows: [[3n]] },
        ],
      },
    }),
  );

  const first = within(screen.getByRole("region", { name: "結果 1" }));
  const second = within(screen.getByRole("region", { name: "結果 2" }));
  await user.click(first.getByRole("button", { name: "グラフを表示" }));
  await user.selectOptions(
    first.getByRole("combobox", { name: "種類" }),
    "scatter",
  );
  await user.selectOptions(first.getByRole("combobox", { name: "X軸" }), "0");
  await user.selectOptions(first.getByRole("combobox", { name: "Y軸" }), "1");
  const plottedRow = first.getByRole<HTMLSelectElement>("combobox", {
    name: "グラフ上の行",
  });
  await user.selectOptions(plottedRow, "2");

  const transposeName = "行と列を入れ替える";
  const transpose = first.getByRole("button", { name: transposeName });
  await user.click(transpose);
  expect(transpose.getAttribute("aria-pressed")).toBe("true");
  expect(
    second
      .getByRole("button", { name: transposeName })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  expect(second.getByRole("columnheader", { name: "count" })).toBeTruthy();
  expect(plottedRow.value).toBe("2");
  const table = within(first.getByRole("table"));
  const amount = table.getByRole("rowheader", { name: "2. amount" });
  expect(
    within(amount.closest("tr")!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["4", "NULL", "4"]);

  const go = first.getByRole("button", { name: "結果行へ移動" });
  await user.click(go);
  expect(document.activeElement).toBe(
    table.getByRole("columnheader", { name: "3 行目" }),
  );
  expect(transpose.getAttribute("aria-pressed")).toBe("true");

  await user.click(transpose);
  await user.click(go);
  expect(document.activeElement).toBe(
    first.getByRole("row", { name: "3 行目" }),
  );
});

it("転置した表で同名と名前のない列を区別し、元の値の表記を保つ", async () => {
  const user = userEvent.setup();
  render(<Preview sql text={'SELECT 1 AS cost, 2 AS cost, 3 AS "";'} />);
  act(() =>
    workers.instances[0].onmessage?.({
      data: {
        tables: [
          {
            columns: ["cost", "cost", ""],
            rows: [
              [
                9007199254740992n,
                { kind: "blob" },
                { kind: "truncated", text: "先頭" },
              ],
              [9007199254740993n, null, ""],
            ],
          },
          { columns: ["no_match"], rows: [] },
        ],
      },
    }),
  );

  const transposeName = "行と列を入れ替える";
  const first = within(screen.getByRole("region", { name: "結果 1" }));
  await user.click(first.getByRole("button", { name: transposeName }));
  const table = within(first.getByRole("table"));
  const cells = (column: string) =>
    within(table.getByRole("rowheader", { name: column }).closest("tr")!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
  expect(cells("1. cost")).toEqual(["9007199254740992", "9007199254740993"]);
  expect(cells("2. cost")).toEqual(["[BLOB]", "NULL"]);
  expect(cells("3. 名前なし")).toEqual(["先頭…", ""]);
  expect(table.getByTitle("残りの文字を省略")).toBeTruthy();

  const empty = within(screen.getByRole("region", { name: "結果 2" }));
  const emptyTranspose = empty.getByRole<HTMLButtonElement>("button", {
    name: transposeName,
  });
  expect(emptyTranspose.disabled).toBe(true);
  expect(empty.getByRole("columnheader", { name: "no_match" })).toBeTruthy();
  expect(empty.queryByRole("cell")).toBeNull();
});

it("SQL を変更すると前の表とグラフを消し、古い結果が遅れても復活しない", async () => {
  const user = userEvent.setup();
  const view = render(<Preview sql text="SELECT 91;" />);
  const [first] = workers.instances;
  const previous: QueryResponse = {
    tables: [{ columns: ["first"], rows: [[91n]] }],
  };
  act(() => first.onmessage?.({ data: previous }));
  await user.click(screen.getByRole("button", { name: "グラフを表示" }));
  expect(screen.getByRole("group", { name: "結果グラフ" })).toBeTruthy();

  view.rerender(<Preview sql text="SELECT 12;" />);
  expect(screen.getByText("実行中…")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("group", { name: "結果グラフ" })).toBeNull();
  act(() => first.onmessage?.({ data: previous }));
  expect(screen.queryByText("91")).toBeNull();

  const next = workers.instances[1];
  act(() =>
    next.onmessage?.({
      data: { tables: [{ columns: ["next"], rows: [[12n]] }] },
    }),
  );
  expect(screen.getByRole("cell").textContent).toBe("12");
  expect(
    screen
      .getByRole("button", { name: "グラフを表示" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

it("空の結果、数値のない結果、両軸がそろわない結果を表示する", async () => {
  const user = userEvent.setup();
  render(<Preview sql text="SELECT NULL;" />);
  act(() =>
    workers.instances[0].onmessage?.({
      data: {
        tables: [
          { columns: ["empty"], rows: [] },
          {
            columns: ["note"],
            rows: [["3"], [null], [{ kind: "blob" }], [Infinity]],
          },
          {
            columns: ["first", "second"],
            rows: [
              [3n, null],
              [null, 5n],
            ],
          },
        ],
      },
    }),
  );
  const [empty, text, disjoint] = screen.getAllByRole("region");
  for (const result of [empty, text, disjoint])
    await user.click(
      within(result).getByRole("button", { name: "グラフを表示" }),
    );
  expect(within(empty).getByText("結果は0行です。")).toBeTruthy();
  expect(
    within(text).getByText("グラフに表示できる数値がありません。"),
  ).toBeTruthy();

  const axes = within(disjoint);
  await user.selectOptions(axes.getByRole("combobox", { name: "X軸" }), "0");
  await user.selectOptions(axes.getByRole("combobox", { name: "Y軸" }), "1");
  expect(
    axes.getByText("選んだ軸の両方に数値がある行はありません。"),
  ).toBeTruthy();
  expect(axes.queryByRole("button", { name: "結果行へ移動" })).toBeNull();
  expect(axes.getAllByRole("row")).toHaveLength(3);
});

it("折れ線の点から選んだ行は散布図でも保ち、軸を変えたら選び直す", async () => {
  const user = userEvent.setup();
  render(<Preview sql text="SELECT day, amount FROM costs;" />);
  act(() =>
    workers.instances[0].onmessage?.({
      data: {
        tables: [
          {
            columns: ["day", "amount", ""],
            rows: [
              [1n, -1n, { kind: "truncated", text: "先頭" }],
              [2n, 0n, 1n],
              [3n, 100n, null],
            ],
          },
        ],
      },
    }),
  );
  expect(screen.getByTitle("残りの文字を省略")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "グラフを表示" }));
  const axis = (name: string) => screen.getByRole("combobox", { name });
  await user.selectOptions(axis("Y軸"), "1");
  const point = () =>
    screen.getByRole("button", { name: "2 行目 · X 2 · Y 0" });
  await user.click(point());
  await user.selectOptions(axis("種類"), "line");
  expect(point().getAttribute("aria-pressed")).toBe("true");
  await user.click(screen.getByRole("button", { name: "1 行目 · X 1 · Y -1" }));
  await user.selectOptions(axis("種類"), "scatter");
  expect((axis("グラフ上の行") as HTMLSelectElement).value).toBe("0");
  await user.selectOptions(axis("X軸"), "2");
  expect(
    screen
      .getByRole("button", { name: "結果行へ移動" })
      .hasAttribute("disabled"),
  ).toBe(true);
  await user.selectOptions(axis("X軸"), "");
  await user.click(point());
  await user.click(screen.getByRole("button", { name: "結果行へ移動" }));
  expect(document.activeElement).toBe(
    screen.getByRole("row", { name: "2 行目" }),
  );
});
