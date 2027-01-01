// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type {
  FolderDetail,
  FolderResult,
} from "../../../src/modules/folderComparison/contract.ts";
import { deferred } from "../../../test/deferred.ts";
import { FolderComparison } from "./FolderComparison.tsx";

Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  },
  close: {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
    },
  },
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

vi.mock("./ReadOnlyDiff.tsx", () => ({
  ReadOnlyDiff: ({
    before,
    after,
    onIncomplete,
  }: {
    before: string;
    after: string;
    onIncomplete: () => void;
  }) => (
    <div>
      <span>
        {before} → {after}
      </span>
      <button onClick={onIncomplete}>差分計算の打ち切り</button>
    </div>
  ),
}));

const comparison: FolderResult = {
  revision: "one",
  left: "/example/before",
  right: "/example/after",
  mode: "bytes",
  incomplete: false,
  rows: [{ id: 1, path: "src/index.ts", status: "different" }],
};

it("選択したフォルダーの名前と変更された相対パスを表示する", async () => {
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "chooseComparisonFolders" ? comparison : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  render(<FolderComparison onClose={vi.fn()} />);

  await userEvent.click(
    screen.getByRole("button", { name: "フォルダーを選択して比較" }),
  );

  expect(await screen.findByText("/example/before")).toBeTruthy();
  expect(screen.getByText("/example/after")).toBeTruthy();
  expect(
    screen.getByRole("option", { name: /src\/index.ts.*内容が異なる/ }),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "chooseComparisonFolders",
    expect.stringMatching(/^[\da-f-]{36}$/),
  );
});

it("絞り込み後も片側の区分を示し、左右交換と再比較で選んだ基準を使う", async () => {
  const allRows: FolderResult = {
    ...comparison,
    incomplete: true,
    rows: [
      ...comparison.rows,
      { id: 2, path: "README.md", status: "left" },
      { id: 3, path: "src/same.ts", status: "same" },
      { id: 4, path: "src/missing.ts", status: "unavailable", reason: "limit" },
    ],
  };
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
    if (key === "chooseComparisonFolders") return allRows;
    if (key === "refreshComparisonFolders")
      return { ...allRows, revision: "two", mode: "modified" };
    return undefined;
  });
  vi.stubGlobal("grove", { invoke });
  render(<FolderComparison onClose={vi.fn()} />);

  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選択して比較" }),
  );
  expect(await screen.findByText(/未検査の項目があります/)).toBeTruthy();
  expect(screen.queryByRole("option", { name: /same.ts/ })).toBeNull();

  const filter = screen.getByRole("textbox", { name: "相対パスで絞り込む" });
  await user.type(filter, "src/*unknown*.ts");
  expect(screen.queryByRole("option", { name: /missing.ts/ })).toBeNull();
  await user.clear(filter);
  await user.type(filter, "src/*i*.ts");
  expect(screen.getByRole("option", { name: /missing.ts/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /README.md/ })).toBeNull();
  await user.clear(filter);
  await user.type(filter, "README");
  expect(
    screen.getByRole("option", { name: /README.md.*左のみ/ }),
  ).toBeTruthy();
  expect(screen.queryByRole("option", { name: /index.ts/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "左右を入れ替え" }));
  expect(
    screen.getByRole("option", { name: /README.md.*右のみ/ }),
  ).toBeTruthy();

  await user.selectOptions(
    screen.getByRole("combobox", { name: "比較基準" }),
    "modified",
  );
  await screen.findByRole("option", { name: /README.md.*右のみ/ });
  expect(invoke).toHaveBeenCalledWith(
    "refreshComparisonFolders",
    invoke.mock.calls[0]?.[1],
    "modified",
  );
  expect((filter as HTMLInputElement).value).toBe("README");
});

it("行を開くと現在の本文だけを表示し、IME の変換確定で行を開かない", async () => {
  const first = deferred<FolderDetail>();
  const second = deferred<FolderDetail>();
  const result: FolderResult = {
    ...comparison,
    rows: [
      ...comparison.rows,
      { id: 2, path: "src/second.ts", status: "different" },
    ],
  };
  const invoke = vi.fn(async (key: string, ...args: unknown[]) => {
    if (key === "chooseComparisonFolders") return result;
    if (key === "readFolderDifference")
      return args[2] === 1 ? first.promise : second.promise;
    return undefined;
  });
  vi.stubGlobal("grove", { invoke });
  const { unmount } = render(<FolderComparison onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選択して比較" }),
  );

  const list = await screen.findByRole("listbox", { name: "比較結果" });
  list.focus();
  fireEvent.keyDown(list, { key: "Enter", isComposing: true });
  expect(
    invoke.mock.calls.filter(([key]) => key === "readFolderDifference"),
  ).toHaveLength(0);
  await user.keyboard("{Enter}");
  await user.keyboard("{ArrowDown}{Enter}");
  await act(() =>
    second.resolve({ status: "ready", left: "変更前2", right: "変更後2" }),
  );
  expect(await screen.findByText("変更前2 → 変更後2")).toBeTruthy();
  await act(() =>
    first.resolve({ status: "ready", left: "変更前1", right: "変更後1" }),
  );
  expect(screen.queryByText("変更前1 → 変更後1")).toBeNull();

  unmount();
  const session = invoke.mock.calls[0]?.[1];
  expect(invoke).toHaveBeenCalledWith(
    "readFolderDifference",
    session,
    "one",
    1,
  );
  expect(invoke).toHaveBeenCalledWith(
    "readFolderDifference",
    session,
    "one",
    2,
  );
  expect(invoke).toHaveBeenCalledWith("closeFolderComparison", session);
});

it("選択を取り消したあと比較を開始し直せ、閉じた画面に結果を戻さない", async () => {
  const pendingChoice = deferred<FolderResult>();
  let attempts = 0;
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
    if (key !== "chooseComparisonFolders") return;
    if (++attempts === 1) return;
    return pendingChoice.promise;
  });
  vi.stubGlobal("grove", { invoke });

  const close = vi.fn();
  const user = userEvent.setup();
  const { unmount } = render(<FolderComparison onClose={close} />);
  const choose = screen.getByRole("button", {
    name: "フォルダーを選択して比較",
  });
  await user.click(choose);
  await user.click(choose);
  await user.click(
    screen.getByRole("button", { name: "比較を中止して閉じる" }),
  );
  expect(close).toHaveBeenCalledOnce();
  await act(() => pendingChoice.resolve(comparison));
  expect(screen.queryByText(comparison.left)).toBeNull();
  unmount();
  const sessions = invoke.mock.calls
    .filter(([key]) => key === "chooseComparisonFolders")
    .map(([, session]) => session);
  expect(sessions).toHaveLength(2);
  expect(sessions[0]).not.toBe(sessions[1]);
  expect(invoke).toHaveBeenCalledWith("closeFolderComparison", sessions[0]);
  expect(invoke).toHaveBeenCalledWith("closeFolderComparison", sessions[1]);
});

it("次のページの項目も選べ、狭い画面で一覧へ戻ると選択した行に戻る", async () => {
  const result: FolderResult = {
    ...comparison,
    rows: Array.from({ length: 101 }, (_, index) => ({
      id: index,
      path: `src/file-${index}.ts`,
      status: "different",
    })),
  };
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
    if (key === "chooseComparisonFolders") return result;
    if (key === "readFolderDifference") return { status: "binary" };
  });
  vi.stubGlobal("grove", { invoke });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));

  const user = userEvent.setup();
  render(<FolderComparison onClose={vi.fn()} />);
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選択して比較" }),
  );
  await screen.findByRole("listbox");
  expect(screen.getAllByRole("option", { name: /^src\/file-/ })).toHaveLength(
    100,
  );
  await user.click(screen.getByRole("button", { name: "次のページ" }));
  const entry = screen.getByRole("option", { name: /src\/file-100.ts/ });
  await user.click(entry);
  const heading = screen.getByRole("heading", { name: "src/file-100.ts" });
  expect(document.activeElement).toBe(heading);
  expect(
    await screen.findByText(/UTF-8 の本文として表示できません/),
  ).toBeTruthy();
  await user.click(
    screen.getByRole("button", { name: "比較結果の一覧へ戻る" }),
  );
  const list = screen.getByRole("listbox");
  await vi.waitFor(() => expect(document.activeElement).toBe(list));
  expect(list.getAttribute("aria-activedescendant")).toBe(entry.id);
});

it("再読込に失敗したら前回の一覧と明示し、閉じずに選び直せる", async () => {
  let count = 0;
  const invoke = vi.fn(async (key: string) => {
    if (key === "chooseComparisonFolders")
      return ++count === 1 ? comparison : { ...comparison, left: "/new" };
    if (key === "refreshComparisonFolders") throw Error("置換");
  });
  vi.stubGlobal("grove", { invoke });
  render(<FolderComparison onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選択して比較" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "比較を再読み込み" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain("前回");
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選び直す" }),
  );
  expect(await screen.findByText("/new")).toBeTruthy();
  expect(screen.queryByText(comparison.left)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    "closeFolderComparison",
    invoke.mock.calls[0]?.at(1),
  );
});

it("形式だけが違う行の左右を入れ替え、計算が打ち切られたら部分結果を隠す", async () => {
  const invoke = vi.fn(async (key: string) => {
    if (key === "chooseComparisonFolders") return comparison;
    if (key === "readFolderDifference")
      return { status: "ready", left: "\uFEFF旧\r\n", right: "旧\n" };
  });
  vi.stubGlobal("grove", { invoke });
  render(<FolderComparison onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選択して比較" }),
  );
  await user.click(await screen.findByRole("option", { name: /index.ts/ }));
  expect(await screen.findByText(/バイトは異なりますが/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "左右を入れ替え" }));
  expect(screen.getByText(/→/).textContent).toBe("旧\n → \uFEFF旧\r\n");
  await user.click(screen.getByRole("button", { name: "差分計算の打ち切り" }));
  expect(screen.getByRole("alert").textContent).toContain(
    "最後まで計算できません",
  );
  expect(screen.queryByText(/→/)).toBeNull();
});

it("比較対象外の行では本文を要求せず、片側ファイルの再取得失敗を表示する", async () => {
  const invoke = vi.fn(async (key: string) => {
    if (key === "chooseComparisonFolders")
      return {
        ...comparison,
        rows: [
          { id: 0, path: "link", status: "unavailable", reason: "unsupported" },
          {
            id: 1,
            path: "right",
            status: "right",
            right: { size: 512, modifiedNs: "123456789" },
          },
        ],
      };
    if (key === "readFolderDifference") throw Error("消失");
  });
  vi.stubGlobal("grove", { invoke });
  render(<FolderComparison onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選択して比較" }),
  );
  await user.click(await screen.findByRole("option", { name: /link/ }));
  expect(screen.getByText(/比較に対応していない/)).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "左右を入れ替え" }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "表示する状態" }),
    "left",
  );
  await user.click(screen.getByRole("option", { name: /right.*左のみ/ }));
  expect(await screen.findByText("本文を読み取れませんでした。")).toBeTruthy();
  expect(screen.getByText(/左 · 512 B.*123456789/)).toBeTruthy();
});
it("フォルダーの取得失敗を通知し、選択をやり直して再読込中に閉じられる", async () => {
  const refresh = deferred<FolderResult>();
  let failed = false;
  const invoke = vi.fn(async (key: string) => {
    if (key === "chooseComparisonFolders") {
      if (!failed) {
        failed = true;
        throw Error("取得できません");
      }
      return comparison;
    }
    if (key === "refreshComparisonFolders") return refresh.promise;
  });
  vi.stubGlobal("grove", { invoke });
  const onClose = vi.fn();
  render(<FolderComparison onClose={onClose} />);
  const user = userEvent.setup();
  const choose = screen.getByRole("button", {
    name: "フォルダーを選択して比較",
  });
  await user.click(choose);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "選択し直して",
  );
  await user.click(choose);
  const reload = await screen.findByRole("button", {
    name: "比較を再読み込み",
  });
  await user.click(reload);
  await user.click(reload);
  await user.click(screen.getByRole("option", { name: /index.ts/ }));
  expect(
    invoke.mock.calls.filter(([key]) => key === "refreshComparisonFolders"),
  ).toHaveLength(1);
  expect(
    invoke.mock.calls.some(([key]) => key === "readFolderDifference"),
  ).toBe(false);
  await user.click(
    screen.getByRole("button", { name: "比較を中止して閉じる" }),
  );
  expect(onClose).toHaveBeenCalledOnce();
  await act(() => refresh.resolve({ ...comparison, left: "/late" }));
  expect(screen.queryByText("/late")).toBeNull();
});
it("フォルダーの選び直しを取り消しても絞り込みと元の比較を保つ", async () => {
  let count = 0;
  const invoke = vi.fn(async (key: string) => {
    if (key === "chooseComparisonFolders" && ++count === 1) return comparison;
  });
  vi.stubGlobal("grove", { invoke });
  render(<FolderComparison onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選択して比較" }),
  );
  const filter = await screen.findByRole("textbox", {
    name: "相対パスで絞り込む",
  });
  await user.type(filter, "index");
  await user.click(
    screen.getByRole("button", { name: "フォルダーを選び直す" }),
  );
  expect(screen.getByRole("textbox", { name: "相対パスで絞り込む" })).toBe(
    filter,
  );
  expect((filter as HTMLInputElement).value).toBe("index");
  expect(screen.getByRole("option", { name: /index.ts/ })).toBeTruthy();
});
