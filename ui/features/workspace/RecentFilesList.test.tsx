// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecentFilesList } from "./RecentFilesList.tsx";

afterEach(cleanup);

const paths = ["current.ts", "previous.ts"];
const props = {
  paths,
  current: paths[0],
  open: () => {},
  close: () => {},
};

it("履歴が読み込まれたら初期フォーカスを直前の別ファイルに移す", () => {
  const { rerender } = render(<RecentFilesList {...props} checking />);
  screen.getByRole("button", { name: "閉じる" }).focus();

  rerender(<RecentFilesList {...props} files={paths} checking={false} />);

  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "previous.ts" }),
  );
});

it.each([
  {
    input: "ポインター",
    start: (button: HTMLElement) => fireEvent.pointerDown(button),
  },
  {
    input: "Spaceキー",
    start: (button: HTMLElement) => fireEvent.keyDown(button, { key: " " }),
  },
])(
  "閉じるボタンを$input で操作中は読み込み後もフォーカスを保つ",
  ({ start }) => {
    const { rerender } = render(<RecentFilesList {...props} checking />);
    const close = screen.getByRole("button", { name: "閉じる" });
    close.focus();
    start(close);

    rerender(<RecentFilesList {...props} files={paths} checking={false} />);

    expect(document.activeElement).toBe(close);
  },
);

it("作業ツリーに残るファイルだけを表示し、現在のファイルと同名の別ファイルを区別できる", () => {
  const open = vi.fn();
  const close = vi.fn();
  const showLocations = vi.fn();
  const files = ["east/main.ts", "west/main.ts"];
  const pane = render(
    <RecentFilesList
      paths={["deleted.ts", ...files]}
      files={files}
      checking={false}
      current="east/main.ts"
      loadingCurrent
      open={open}
      close={close}
      showLocations={showLocations}
    />,
  );
  expect(screen.queryByRole("button", { name: "deleted.ts" })).toBeNull();
  const current = screen.getByRole<HTMLButtonElement>("button", {
    name: "east/main.ts",
  });
  expect(current.disabled).toBe(true);
  expect(current.getAttribute("aria-current")).toBe("true");
  expect(current.textContent).toContain("読み込み中");
  fireEvent.click(current);
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "west/main.ts" }));
  expect(open).toHaveBeenCalledExactlyOnceWith("west/main.ts");
  fireEvent.click(screen.getByRole("button", { name: "最近の位置" }));
  expect(showLocations).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(close).toHaveBeenCalledOnce();
  pane.rerender(
    <RecentFilesList
      {...props}
      paths={files}
      files={files}
      checking={false}
      current="east/main.ts"
    />,
  );
  expect(current.textContent).toContain("表示中");
});

it("履歴が空の状態と一覧を取得できない状態と削除済みの状態を区別する", () => {
  const pane = render(
    <RecentFilesList {...props} paths={[]} checking={false} />,
  );
  expect(screen.getByRole("status").textContent).toBe(
    "このセッションで最近開いたファイルはありません。",
  );
  pane.rerender(<RecentFilesList {...props} checking={false} />);
  expect(screen.getByRole("status").textContent).toMatch(
    /ファイル一覧を取得できませんでした/,
  );
  pane.rerender(
    <RecentFilesList {...props} files={["new.ts"]} checking={false} />,
  );
  expect(screen.getByRole("status").textContent).toBe(
    "最近開いたファイルは現在の作業ツリーにありません。",
  );
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["閉じる"]);
});

it("閉じるから別の操作に移った後に履歴が読み込まれてもフォーカスを戻さない", () => {
  const showLocations = vi.fn();
  const pane = render(
    <RecentFilesList {...props} checking showLocations={showLocations} />,
  );
  const close = screen.getByRole("button", { name: "閉じる" });
  close.focus();
  fireEvent.keyDown(close, { key: "Tab" });
  const locations = screen.getByRole("button", { name: "最近の位置" });
  locations.focus();
  pane.rerender(
    <RecentFilesList
      {...props}
      files={paths}
      checking={false}
      showLocations={showLocations}
    />,
  );
  expect(document.activeElement).toBe(locations);
});

it("開始時のフォーカスが別ペインにある間に履歴が読めても入力を中断しない", () => {
  const pane = render(
    <>
      <textarea aria-label="依頼" />
      <RecentFilesList {...props} checking />
    </>,
  );
  const composer = screen.getByRole("textbox", { name: "依頼" });
  composer.focus();
  pane.rerender(
    <>
      <textarea aria-label="依頼" />
      <RecentFilesList {...props} files={paths} checking={false} />
    </>,
  );
  expect(document.activeElement).toBe(composer);
  expect(screen.getByRole("button", { name: "previous.ts" })).toBeTruthy();
});
