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
import { NearbyFiles } from "./NearbyFiles.tsx";

afterEach(cleanup);

const session = { name: "請求処理", cwd: "/trees/invoice" };
const paths = [
  "source/current.txt",
  "source/before.txt",
  "source/neighbor.txt",
  "source/nested/report.txt",
  "source/nested/summary.txt",
  "source-other/decoy.txt",
  "root.txt",
];

function button(name: string) {
  return screen.getByRole("button", { name });
}

it("一覧の読み込み、取得失敗、空のフォルダーとセッション未選択を区別する", () => {
  const open = vi.fn();
  const close = vi.fn();
  const props = { open, close };
  const { rerender } = render(
    <NearbyFiles {...props} session={session} checking />,
  );
  expect(screen.getByRole("status").textContent).toMatch(
    /ファイル一覧を確認中/,
  );
  rerender(<NearbyFiles {...props} session={session} />);
  expect(screen.getByRole("status").textContent).toMatch(
    /ファイル一覧を取得できませんでした/,
  );
  rerender(<NearbyFiles {...props} session={session} files={[]} />);
  expect(screen.getByRole("status").textContent).toMatch(
    /表示できるファイルはありません/,
  );
  expect(screen.queryByRole("list")).toBeNull();
  rerender(<NearbyFiles {...props} session={session} files={["root.txt"]} />);
  expect(screen.queryByRole("status")).toBeNull();
  rerender(<NearbyFiles {...props} />);
  expect(screen.getByRole("status").textContent).toMatch(
    /セッションを選んでください/,
  );
  expect(screen.getAllByRole("button")).toEqual([button("閉じる")]);
  fireEvent.click(button("閉じる"));
  expect(close).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
});

it("フォルダーの親子と兄弟をたどり、選んだファイルの相対パスを渡す", async () => {
  const open = vi.fn();
  const user = userEvent.setup();
  render(
    <NearbyFiles
      session={session}
      current="source/current.txt"
      files={paths}
      open={open}
      close={() => {}}
    />,
  );
  const current = button("source/current.txt");
  expect(current.getAttribute("aria-current")).toBe("true");
  expect(button("source/before.txt").hasAttribute("aria-current")).toBe(false);
  expect(button("フォルダー source/nested/").hasAttribute("aria-current")).toBe(
    false,
  );
  expect(
    screen
      .getAllByRole("button")
      .map((entry) => entry.getAttribute("aria-label")),
  ).toEqual([
    "親フォルダーに戻る",
    "source/before.txt",
    "source/current.txt",
    "source/neighbor.txt",
    "フォルダー source/nested/",
    null,
  ]);
  await user.tab();
  expect(document.activeElement).toBe(current);
  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowRight}");
  expect(document.activeElement).toBe(button("source/nested/report.txt"));
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(button("フォルダー source/nested/"));
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(button("フォルダー source/"));
  expect(
    screen.queryByRole("button", { name: "親フォルダーに戻る" }),
  ).toBeNull();
  await user.keyboard("{ArrowLeft}{ArrowUp}{ArrowRight}");
  expect(document.activeElement).toBe(button("source-other/decoy.txt"));
  await user.keyboard("{Enter}");
  expect(open).toHaveBeenCalledExactlyOnceWith("source-other/decoy.txt");
});

it("親の行を選ぶと元のフォルダーに戻り、修飾キーや変換中のキーでは移動しない", async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  const { rerender } = render(
    <NearbyFiles
      session={session}
      files={paths}
      open={open}
      close={() => {}}
    />,
  );
  const root = button("root.txt");
  act(() => root.focus());
  await user.keyboard(
    "{ArrowUp}{ArrowRight}{ArrowDown}{ArrowDown}{ArrowRight}",
  );
  const file = button("source/before.txt");
  expect(document.activeElement).toBe(file);
  for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
    fireEvent.keyDown(file, { key: "ArrowDown", [modifier]: true });
    expect(document.activeElement).toBe(file);
  }
  for (const key of ["Enter", "Escape", " "])
    expect(fireEvent.keyDown(file, { key, isComposing: true })).toBe(false);
  expect(fireEvent.keyDown(file, { key: "ArrowUp" })).toBe(false);
  expect(document.activeElement).toBe(button("親フォルダーに戻る"));
  await user.keyboard("{ArrowDown}");
  expect(fireEvent.keyDown(file, { key: "ArrowDown", keyCode: 229 })).toBe(
    true,
  );
  expect(document.activeElement).toBe(file);
  expect(open).not.toHaveBeenCalled();
  await user.click(button("親フォルダーに戻る"));
  expect(document.activeElement).toBe(button("フォルダー source/"));
  await user.click(button("フォルダー source/"));
  rerender(
    <NearbyFiles
      session={session}
      files={["root.txt"]}
      open={open}
      close={() => {}}
    />,
  );
  expect(screen.getByRole("status").textContent).toMatch(
    /表示できるファイルはありません/,
  );
  await user.click(button("親フォルダーに戻る"));
  expect(document.activeElement).toBe(button("root.txt"));
});

it("ファイル一覧の到着と更新がTabで戻る位置を保つ", async () => {
  const props = { session, open: vi.fn(), close: vi.fn() };
  const user = userEvent.setup();
  const { rerender } = render(<NearbyFiles {...props} checking />);
  act(() => button("閉じる").focus());
  rerender(<NearbyFiles {...props} files={["b.txt", "c.txt"]} />);
  const first = button("b.txt");
  expect(document.activeElement).toBe(first);
  rerender(<NearbyFiles {...props} files={["a.txt", "b.txt", "c.txt"]} />);
  await user.tab();
  expect(document.activeElement).toBe(button("閉じる"));
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(first);
  rerender(<NearbyFiles {...props} files={["a.txt", "c.txt"]} />);
  expect(document.activeElement).toBe(button("a.txt"));
  rerender(<NearbyFiles {...props} files={[]} />);
  expect(document.activeElement).toBe(button("閉じる"));
});

it("先頭と末尾およびページ境を上下キーで選んで移動できる", async () => {
  const paths = Array.from(
    { length: 201 },
    (_, index) => `file-${String(index).padStart(3, "0")}.txt`,
  );
  const user = userEvent.setup();
  const open = vi.fn();
  render(
    <NearbyFiles
      session={session}
      files={paths}
      current="file-120.txt"
      open={open}
      close={() => {}}
    />,
  );
  expect(screen.getAllByRole("listitem")).toHaveLength(80);
  expect(screen.queryByRole("button", { name: "file-000.txt" })).toBeNull();
  act(() => button("file-120.txt").focus());
  await user.keyboard("{Home}{ArrowUp}");
  expect(document.activeElement).toBe(button("file-000.txt"));
  expect(screen.getByText("1–80 / 201 件")).toBeTruthy();
  expect(
    button("file-000.txt").closest("li")?.getAttribute("aria-posinset"),
  ).toBe("1");
  expect((button("前のページ") as HTMLButtonElement).disabled).toBe(true);
  await user.click(button("次のページ"));
  expect(document.activeElement).toBe(button("file-080.txt"));
  await user.keyboard("{ArrowUp}{ArrowDown}");
  expect(document.activeElement).toBe(button("file-080.txt"));
  await user.keyboard("{End}{ArrowDown}");
  expect(document.activeElement).toBe(button("file-200.txt"));
  expect((button("次のページ") as HTMLButtonElement).disabled).toBe(true);
  await user.click(button("前のページ"));
  expect(document.activeElement).toBe(button("file-080.txt"));
  await user.keyboard("{PageDown}{PageUp}{Enter}");
  expect(open).toHaveBeenCalledExactlyOnceWith("file-080.txt");
});

it.each([
  { total: 81, remaining: 80, file: "file-000.txt" },
  { total: 161, remaining: 160, file: "file-120.txt" },
])(
  "ページを移るボタンにフォーカス中に候補が$total件から$remaining件へ減ると選択中のファイルに戻る",
  async ({ total, remaining, file }) => {
    const paths = Array.from(
      { length: total },
      (_, index) => `file-${String(index).padStart(3, "0")}.txt`,
    );
    const props = { session, current: file, open: vi.fn(), close: vi.fn() };
    const user = userEvent.setup();
    const { rerender } = render(<NearbyFiles {...props} files={paths} />);
    const current = button(file);
    act(() => current.focus());
    if (total > 81) await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(button("次のページ"));
    rerender(<NearbyFiles {...props} files={paths.slice(0, remaining)} />);
    expect(document.activeElement).toBe(current);
    const next = screen.queryByRole<HTMLButtonElement>("button", {
      name: "次のページ",
    });
    expect(next?.disabled ?? null).toBe(remaining === 80 ? null : true);
  },
);

it("同名の子フォルダーに入った後で先に並ぶファイルが増えても上下キーで移動できる", async () => {
  const props = { session, open: vi.fn(), close: vi.fn() };
  const user = userEvent.setup();
  const { rerender } = render(
    <NearbyFiles {...props} files={["a/a/file.txt"]} />,
  );
  act(() => button("フォルダー a/").focus());
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(button("フォルダー a/a/"));
  rerender(<NearbyFiles {...props} files={["a/0.txt", "a/a/file.txt"]} />);
  expect(document.activeElement).toBe(button("フォルダー a/a/"));
  await user.keyboard("{ArrowUp}");
  expect(document.activeElement).toBe(button("a/0.txt"));
});

it.each(["クリック", "Spaceキー", "IMEのEnter"] as const)(
  "読み込み中に閉じるボタンで%sを操作したときはフォーカスを正しく扱う",
  (method) => {
    const props = { session, open: vi.fn(), close: vi.fn() };
    const { rerender } = render(<NearbyFiles {...props} checking />);
    const close = button("閉じる");
    act(() => close.focus());
    let defaultAllowed = true;
    if (method === "クリック") fireEvent.pointerDown(close);
    else if (method === "Spaceキー") fireEvent.keyDown(close, { key: " " });
    else
      defaultAllowed = fireEvent.keyDown(close, {
        key: "Enter",
        isComposing: true,
      });
    expect(defaultAllowed).toBe(method !== "IMEのEnter");
    rerender(<NearbyFiles {...props} files={["ready.txt"]} />);
    expect(document.activeElement).toBe(
      method === "IMEのEnter" ? button("ready.txt") : close,
    );
  },
);

it("候補が空で読み込みが終わってから追加されても操作中の閉じるボタンに留まる", () => {
  const props = { session, open: vi.fn(), close: vi.fn() };
  const { rerender } = render(<NearbyFiles {...props} checking />);
  const close = button("閉じる");
  act(() => close.focus());
  rerender(<NearbyFiles {...props} files={[]} />);
  expect(screen.getByRole("status").textContent).toMatch(
    /表示できるファイルはありません/,
  );
  rerender(<NearbyFiles {...props} files={["added.txt"]} />);
  expect(document.activeElement).toBe(close);
});

it("一覧内の直前のファイルが消えてもフォーカス中の閉じるボタンに留まる", async () => {
  const props = { session, open: vi.fn(), close: vi.fn() };
  const user = userEvent.setup();
  const { rerender } = render(
    <NearbyFiles {...props} files={["a.txt", "b.txt"]} />,
  );
  await user.tab();
  await user.tab();
  const close = button("閉じる");
  expect(document.activeElement).toBe(close);
  rerender(<NearbyFiles {...props} files={["b.txt"]} />);
  expect(document.activeElement).toBe(close);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(button("b.txt"));
});

function loadWhileEditing(files: string[]) {
  const props = {
    session,
    current: "source/current.txt",
    open: vi.fn(),
    close: vi.fn(),
  };
  const { rerender } = render(<NearbyFiles {...props} checking />);
  expect(screen.queryByRole("list")).toBeNull();
  act(() => button("閉じる").focus());
  rerender(<NearbyFiles {...props} files={files} />);
}

it("下層のファイルを開いたまま一覧を待つと、到着後にそのファイルから次へ移れる", async () => {
  const user = userEvent.setup();
  loadWhileEditing(paths);
  expect(document.activeElement).toBe(button("source/current.txt"));
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(button("source/neighbor.txt"));
});

it("一覧取得後に作業ツリーから全ファイルが消えていても親へ戻れる", async () => {
  const user = userEvent.setup();
  loadWhileEditing([]);
  expect(document.activeElement).toBe(button("親フォルダーに戻る"));
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("list")).toBeNull();
  expect(document.activeElement).toBe(button("閉じる"));
});
