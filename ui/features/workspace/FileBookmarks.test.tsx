// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FileBookmarks } from "./FileBookmarks.tsx";
import { sessionBookmarks } from "./bookmarkStorage.ts";

vi.mock("./bookmarkStorage.ts", () => ({
  sessionBookmarks: vi.fn(async () => ["main.ts"]),
}));
afterEach(cleanup);

it("一覧が取得できるまで登録済みのパスを開かず、解除は表示する", async () => {
  const open = vi.fn();
  const props = { session: "session", open, reportBackgroundFailure: vi.fn() };
  const pane = render(<FileBookmarks {...props} checkingFiles />);
  const path = await screen.findByRole<HTMLButtonElement>("button", {
    name: /^main\.ts$/,
  });
  expect(path.disabled).toBe(true);
  expect(screen.getByText("ファイル一覧を確認中です。")).toBeTruthy();

  pane.rerender(<FileBookmarks {...props} checkingFiles={false} />);
  expect(path.disabled).toBe(true);
  expect(screen.getByText(/ファイル一覧を確認できませんでした/)).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "ブックマークを解除 · main.ts" }),
  ).toBeTruthy();

  pane.rerender(
    <FileBookmarks
      {...props}
      checkingFiles={false}
      availableFiles={["main.ts"]}
    />,
  );
  expect(path.disabled).toBe(false);
  fireEvent.click(path);
  expect(open).toHaveBeenCalledExactlyOnceWith("main.ts");
});

it("行の読込失敗を空の一覧と表示せず再試行できる", async () => {
  vi.mocked(sessionBookmarks).mockResolvedValueOnce([]);
  const reload = vi.fn();
  render(
    <FileBookmarks
      session="session"
      checkingFiles={false}
      open={vi.fn()}
      reportBackgroundFailure={vi.fn()}
      lineBookmarks={{
        entries: undefined,
        loading: false,
        loadFailed: true,
        reload,
        add: vi.fn(),
        isAvailable: () => true,
        rename: vi.fn(),
        remove: vi.fn(),
        prepareSave: vi.fn(),
        open: vi.fn(),
      }}
    />,
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "行ブックマークを読み込めません。",
  );
  expect(screen.queryByText("ブックマークはありません。")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  expect(reload).toHaveBeenCalledOnce();
});

it("最後のファイルブックマークを解除したあとも残った行を開ける", async () => {
  vi.mocked(sessionBookmarks)
    .mockResolvedValueOnce(["main.ts"])
    .mockResolvedValueOnce([]);
  const openBookmarks = vi.fn();
  const lineBookmark = {
    id: "bookmark",
    path: "main.ts",
    anchor: {
      line: 2,
      documentVersion: "file",
      lineVersion: "line",
    },
  };
  render(
    <FileBookmarks
      session="session"
      availableFiles={["main.ts"]}
      checkingFiles={false}
      open={vi.fn()}
      reportBackgroundFailure={vi.fn()}
      lineBookmarks={{
        entries: [lineBookmark],
        loading: false,
        loadFailed: false,
        reload: vi.fn(),
        add: vi.fn(),
        isAvailable: () => true,
        rename: vi.fn(),
        remove: vi.fn(),
        prepareSave: vi.fn(),
        open: openBookmarks,
      }}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "ブックマークを解除 · main.ts" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /^main\.ts$/ })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: /^main\.ts:2$/ }));
  expect(openBookmarks).toHaveBeenCalledExactlyOnceWith(lineBookmark);
});
