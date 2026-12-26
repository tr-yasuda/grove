// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FileBookmarks } from "./FileBookmarks.tsx";

vi.mock("./bookmarkStorage.ts", () => ({
  sessionBookmarks: async () => ["main.ts"],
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
