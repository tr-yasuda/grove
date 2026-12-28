// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { FileBookmarks } from "./FileBookmarks.tsx";
import { sessionBookmarks } from "./bookmarkStorage.ts";

vi.mock("./bookmarkStorage.ts", () => ({
  sessionBookmarks: vi.fn(async () => ["main.ts"]),
}));
afterEach(() => {
  cleanup();
  vi.mocked(sessionBookmarks).mockReset();
});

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

it("一覧の取得に失敗しても再試行で登録済みのファイルに戻れる", async () => {
  vi.mocked(sessionBookmarks)
    .mockRejectedValueOnce(new Error("Storage is blocked"))
    .mockResolvedValueOnce(["dir/main.ts"]);
  const open = vi.fn();
  render(
    <FileBookmarks
      session="session"
      availableFiles={["dir/main.ts"]}
      checkingFiles={false}
      current="dir/main.ts"
      open={open}
      reportBackgroundFailure={vi.fn()}
    />,
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "ブックマークを読み込めません。",
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: /^ブックマークに追加/,
    }).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  const path = await screen.findByRole("button", {
    name: "dir/main.ts",
    current: true,
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /^ブックマーク\s*1$/ }),
  );
  fireEvent.click(path);
  expect(open).toHaveBeenCalledExactlyOnceWith("dir/main.ts");
});

it("ファイルを追加すると一覧を開き、保存に失敗した間は登録状態を変えず再試行できる", async () => {
  const save = deferred<string[]>();
  const failure = new Error("Storage is full");
  vi.mocked(sessionBookmarks)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(failure)
    .mockReturnValueOnce(save.promise)
    .mockResolvedValueOnce([]);
  render(
    <FileBookmarks
      session="session"
      availableFiles={["dir/main.ts"]}
      checkingFiles={false}
      current="dir/main.ts"
      open={vi.fn()}
      reportBackgroundFailure={vi.fn()}
    />,
  );
  const add = screen.getByRole<HTMLButtonElement>("button", {
    name: "ブックマークに追加 · dir/main.ts",
  });
  await waitFor(() => expect(add.disabled).toBe(false));
  const toggle = screen.getByRole("button", {
    name: "ブックマーク",
    expanded: false,
  });
  fireEvent.click(toggle);
  expect(screen.getByText("ブックマークはありません。")).toBeTruthy();
  fireEvent.click(toggle);
  fireEvent.click(add);
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /保存できませんでした/,
  );
  expect(screen.queryByRole("button", { name: "dir/main.ts" })).toBeNull();
  fireEvent.click(add);
  fireEvent.click(add);
  expect(add.getAttribute("aria-disabled")).toBe("true");
  expect(sessionBookmarks).toHaveBeenCalledTimes(3);
  await act(async () => save.resolve(["dir/main.ts"]));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    await screen.findByRole("button", { name: "dir/main.ts" }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", {
      name: "開いているファイルのブックマークを解除 · dir/main.ts",
    }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "dir/main.ts" })).toBeNull(),
  );
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(sessionBookmarks).toHaveBeenLastCalledWith("session", {
    path: "dir/main.ts",
    add: false,
  });
});

it("ファイルが削除されたブックマークは開けず、一覧で解除すると見出しにフォーカスを戻す", async () => {
  vi.mocked(sessionBookmarks)
    .mockResolvedValueOnce(["dir/removed.ts"])
    .mockResolvedValueOnce([]);
  const open = vi.fn();
  render(
    <FileBookmarks
      session="session"
      checkingFiles={false}
      availableFiles={["different.ts"]}
      current="external.ts"
      open={open}
      reportBackgroundFailure={vi.fn()}
    />,
  );
  const missing = await screen.findByRole<HTMLButtonElement>("button", {
    name: "dir/removed.ts · ファイル一覧にありません",
  });
  expect(missing.disabled).toBe(true);
  fireEvent.click(missing);
  expect(open).not.toHaveBeenCalled();
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "ブックマークに追加 · external.ts",
    }).disabled,
  ).toBe(true);
  const remove = screen.getByRole("button", {
    name: "ブックマークを解除 · dir/removed.ts",
  });
  remove.focus();
  fireEvent.click(remove);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "ブックマーク", expanded: false }),
    ),
  );
  expect(sessionBookmarks).toHaveBeenLastCalledWith("session", {
    path: "dir/removed.ts",
    add: false,
  });
});

it("画面切替でブックマーク欄を閉じた後の失敗も対象ファイル名を伝える", async () => {
  const save = deferred<string[]>();
  const saving = save.promise.then(() => {
    throw new Error("Storage is no longer writable");
  });
  vi.mocked(sessionBookmarks)
    .mockResolvedValueOnce([])
    .mockReturnValueOnce(saving);
  const report = vi.fn();
  const pane = render(
    <FileBookmarks
      session="session"
      checkingFiles={false}
      availableFiles={["main.ts"]}
      current="main.ts"
      open={vi.fn()}
      reportBackgroundFailure={report}
    />,
  );
  const add = screen.getByRole<HTMLButtonElement>("button", {
    name: "ブックマークに追加 · main.ts",
  });
  await waitFor(() => expect(add.disabled).toBe(false));
  fireEvent.click(add);
  pane.unmount();
  await act(async () => save.resolve([]));
  expect(report).toHaveBeenCalledExactlyOnceWith("main.ts", true);
});

it.each([true, false])(
  "前のセッションの一覧が遅れても表示中のブックマークだけを開ける（取得成功 %s）",
  async (succeeded) => {
    const previous = deferred<void>();
    vi.mocked(sessionBookmarks)
      .mockImplementationOnce(async () => {
        await previous.promise;
        if (!succeeded) throw new Error("Previous session could not be loaded");
        return ["previous.ts"];
      })
      .mockResolvedValueOnce(["current.ts"]);
    const open = vi.fn();
    const props = {
      availableFiles: ["current.ts"],
      checkingFiles: false,
      open,
      reportBackgroundFailure: vi.fn(),
    };
    const pane = render(
      <FileBookmarks key="previous" session="previous" {...props} />,
    );
    pane.rerender(<FileBookmarks key="current" session="current" {...props} />);
    const file = await screen.findByRole("button", { name: "current.ts" });
    await act(async () => previous.resolve());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /previous\.ts/ })).toBeNull();
    fireEvent.click(file);
    expect(open).toHaveBeenCalledExactlyOnceWith("current.ts");
  },
);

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
  const rename = vi.fn().mockResolvedValue(undefined);
  const remove = vi.fn().mockResolvedValue(undefined);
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
        rename,
        remove,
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
  const renameButton = screen.getByRole("button", {
    name: "行ブックマークの名前を変更 · main.ts:2",
  });
  fireEvent.click(renameButton);
  fireEvent.change(screen.getByRole("textbox", { name: "ブックマーク名" }), {
    target: { value: "あとで読む" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(rename).toHaveBeenCalledExactlyOnceWith("bookmark", "あとで読む"),
  );
  const removeButton = await screen.findByRole("button", {
    name: "行ブックマークを解除 · main.ts:2",
  });
  removeButton.focus();
  fireEvent.click(removeButton);
  await waitFor(() =>
    expect(remove).toHaveBeenCalledExactlyOnceWith("bookmark"),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /^ブックマーク\s*1$/ }),
    ),
  );
});
