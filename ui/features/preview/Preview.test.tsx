// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { marked } from "marked";
import Preview from "./Preview.tsx";

const workers = vi.hoisted(() => {
  type Reply = {
    tables?: { columns: string[]; rows: string[][] }[];
    error?: string;
  };
  const instances: QueryWorker[] = [];
  class QueryWorker {
    onmessage?: (event: { data: Reply }) => void;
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
});

it("Markdown の変換に失敗しても画面を維持し、次の文書を表示できる", () => {
  vi.spyOn(marked, "parse").mockImplementationOnce(() => {
    throw new RangeError();
  });
  const view = render(<Preview sql={false} text="変換できない文書" />);
  expect(screen.getByText("Markdown を表示できませんでした。")).toBeTruthy();
  view.rerender(<Preview sql={false} text="# 別の文書" />);
  expect(screen.getByRole("heading", { name: "別の文書" })).toBeTruthy();
});

it("SQL の照会結果を列名と行で表示し、同名の列や重複する行を消さない", () => {
  const sql = "SELECT 1 AS value, 2 AS value UNION ALL SELECT 1, 2;";
  render(<Preview sql text={sql} />);
  expect(screen.getByText("実行中…")).toBeDefined();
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
  ).toEqual(["value", "value"]);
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
