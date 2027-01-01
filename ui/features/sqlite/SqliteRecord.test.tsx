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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SqliteRecord } from "./SqliteRecord.tsx";
import type { SnapshotRows } from "./snapshotData.ts";
import type { SnapshotFilter } from "./snapshotFilter.ts";

const workers: RecordWorker[] = [];

class RecordWorker {
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();

  constructor() {
    workers.push(this);
  }

  pendingReply() {
    const listener = this.onmessage;
    return (data: unknown) =>
      act(() => listener?.(new MessageEvent("message", { data })));
  }
}

beforeEach(() => {
  vi.stubGlobal("Worker", RecordWorker);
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

const rows: SnapshotRows = {
  columns: ["status"],
  rows: [["発送前"], ["発送済み"]],
  moreRows: true,
  omittedColumns: true,
};
const filter = {
  column: 0,
  type: "text",
  value: "order",
} satisfies SnapshotFilter;

it("表示中の2件目を選ぶと、現在の条件で取得した一覧外の列と格納型を読める", async () => {
  const bytes = Uint8Array.of(1, 2, 3).buffer;
  render(
    <SqliteRecord
      bytes={bytes}
      tableIndex={2}
      filter={filter}
      rows={rows}
      onClose={() => {}}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: "行の詳細" });
  const select = within(dialog).getByRole("combobox", { name: "表示行" });
  expect(document.activeElement).toBe(select);
  fireEvent.change(select, { target: { value: "1" } });
  await waitFor(() => expect(workers.at(-1)?.postMessage).toHaveBeenCalled());
  const worker = workers.at(-1)!;
  expect(worker.postMessage.mock.calls[0][0]).toEqual({
    bytes,
    tableIndex: 2,
    filter,
    rowIndex: 1,
    offset: 0,
  });
  expect(worker.postMessage.mock.calls[0][0].bytes).not.toBe(bytes);
  worker.pendingReply()({
    kind: "found",
    offset: 0,
    total: 1,
    fields: [
      {
        label: "一覧外の列",
        type: "integer",
        value: "9223372036854775807",
        byteLength: null,
        truncated: false,
        encoding: null,
      },
    ],
  });
  expect(
    within(dialog).getByRole("rowheader", { name: "一覧外の列" }),
  ).toBeTruthy();
  expect(within(dialog).getByRole("cell", { name: "INTEGER" })).toBeTruthy();
  expect(
    within(dialog).getByRole("cell", { name: "9223372036854775807" }),
  ).toBeTruthy();
});

it("次の行へ移動すると古い応答は破棄し、行を照合できないときは一覧の値に戻る", async () => {
  render(
    <SqliteRecord
      bytes={new ArrayBuffer(1)}
      tableIndex={0}
      rows={rows}
      onClose={() => {}}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: "行の詳細" });
  await waitFor(() => expect(workers).toHaveLength(1));
  const first = workers[0];
  const delayedReply = first.pendingReply();
  fireEvent.click(within(dialog).getByRole("button", { name: "次の行" }));
  await waitFor(() => expect(workers).toHaveLength(2));
  expect(first.terminate).toHaveBeenCalledOnce();
  expect(workers[1].postMessage.mock.calls[0][0].rowIndex).toBe(1);
  expect(
    within(dialog).getByRole<HTMLSelectElement>("combobox", { name: "表示行" })
      .value,
  ).toBe("1");
  workers[1].pendingReply()({ kind: "unsupported" });
  delayedReply({
    kind: "found",
    offset: 0,
    total: 1,
    fields: [
      {
        label: "別の行",
        type: "text",
        value: "古い応答",
        byteLength: 12,
        truncated: false,
        encoding: "text",
      },
    ],
  });
  expect(within(dialog).getByText(/一覧で表示した列と値だけ/u)).toBeTruthy();
  expect(within(dialog).getByRole("cell", { name: "発送済み" })).toBeTruthy();
  expect(within(dialog).queryByText("古い応答")).toBeNull();
  expect(within(dialog).queryByText("発送前")).toBeNull();
});

it("列の次ページを開き、BLOBのバイト数と値の省略を確認する", async () => {
  render(
    <SqliteRecord
      bytes={new ArrayBuffer(1)}
      tableIndex={0}
      rows={rows}
      onClose={() => {}}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: "行の詳細" });
  await waitFor(() => expect(workers).toHaveLength(1));
  workers[0].pendingReply()({
    kind: "found",
    offset: 0,
    total: 17,
    fields: Array.from({ length: 16 }, (_, index) => ({
      label: `列${index + 1}`,
      type: "null",
      value: null,
      byteLength: null,
      truncated: false,
      encoding: null,
    })),
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "次の列ページ" }));
  await waitFor(() => expect(workers).toHaveLength(2));
  expect(workers[1].postMessage.mock.calls[0][0]).toMatchObject({
    offset: 16,
    rowIndex: 0,
  });
  workers[1].pendingReply()({
    kind: "found",
    offset: 16,
    total: 17,
    fields: [
      {
        label: "列17",
        type: "blob",
        value: "ab".repeat(4096),
        byteLength: 4099,
        truncated: true,
        encoding: "hex",
      },
    ],
  });
  const cell = within(dialog).getByRole("cell", { name: /4099 B/u });
  expect(cell.textContent).toContain("16進数");
  expect(cell.textContent).toContain("省略");
  expect(within(dialog).queryByRole("rowheader", { name: "列1" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "前の列ページ" }));
  await waitFor(() => expect(workers).toHaveLength(3));
  expect(workers[2].postMessage.mock.calls[0][0].offset).toBe(0);
});

it("時間切れで読み取りを止め、再試行後に閉じると作業を中止する", async () => {
  vi.useFakeTimers();
  const close = vi.fn();
  const view = render(
    <SqliteRecord
      bytes={new ArrayBuffer(1)}
      tableIndex={0}
      rows={rows}
      onClose={close}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: "行の詳細" });
  await act(async () => {});
  expect(workers).toHaveLength(1);
  act(() => {
    vi.advanceTimersByTime(8_000);
  });
  expect(within(dialog).getByRole("alert").textContent).toMatch(/時間内/u);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  fireEvent.click(within(dialog).getByRole("button", { name: "再試行" }));
  await act(async () => {});
  expect(workers).toHaveLength(2);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(close).toHaveBeenCalledOnce();
  view.unmount();
  expect(workers[1].terminate).toHaveBeenCalledOnce();
});

it("行を戻すと古い値を隠し、行を照合できないときは一覧の各種の値を区別して表示する", async () => {
  render(
    <SqliteRecord
      bytes={new ArrayBuffer(1)}
      tableIndex={0}
      rows={{
        ...rows,
        columns: ["名前", "画像", "備考"],
        rows: [
          [null, { bytes: 123 }, { kind: "invalidText" }],
          ["別の行", null, null],
        ],
      }}
      onClose={() => {}}
    />,
  );
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "次の行" }));
  await act(async () => {});
  workers[1].pendingReply()({ kind: "unsupported" });
  expect(screen.getByText("別の行")).toBeTruthy();
  expect(screen.getByRole("cell", { name: "—" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "前の行" }));
  expect(screen.queryByText("別の行")).toBeNull();
  expect(screen.getByText(/行の詳細を読み取り中/)).toBeTruthy();
  await act(async () => {});
  expect(workers[2].postMessage.mock.calls[0][0].rowIndex).toBe(0);
  workers[2].pendingReply()({ kind: "unsupported" });
  expect(screen.getAllByText("NULL")).toHaveLength(2);
  expect(screen.getByRole("cell", { name: "BLOB" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "TEXT" })).toBeTruthy();
  expect(screen.getByText("BLOB (123 B)")).toBeTruthy();
  expect(screen.getByText("不正な符号化の文字列")).toBeTruthy();
});

it("起動失敗後に再試行し、読み取りと応答のエラーでも選択行を維持する", async () => {
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        throw Error("Worker unavailable");
      }
    },
  );
  render(
    <SqliteRecord
      bytes={new ArrayBuffer(1)}
      tableIndex={0}
      rows={rows}
      onClose={() => {}}
    />,
  );
  await act(async () => {});
  expect(screen.getByRole("alert").textContent).toMatch(/読み取れません/);
  vi.stubGlobal("Worker", RecordWorker);
  fireEvent.click(screen.getByRole("button", { name: "次の行" }));
  await act(async () => {});
  for (const event of ["onerror", "onmessageerror"] as const) {
    const active = workers.at(-1)!;
    act(() => active[event]?.());
    expect(active.terminate).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert").textContent).toMatch(/読み取れません/);
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    await act(async () => {});
    expect(workers.at(-1)).not.toBe(active);
    expect(workers.at(-1)!.postMessage.mock.calls[0][0].rowIndex).toBe(1);
  }
  workers.at(-1)!.pendingReply()({ kind: "unsupported" });
  expect(screen.getByText("発送済み")).toBeTruthy();
});
