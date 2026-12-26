// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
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
