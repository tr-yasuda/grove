// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { Change } from "../../shared/bridge.ts";
import { ReviewProgress, type ReviewScope } from "./ReviewProgress.tsx";
import type { Viewed } from "./progress.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const initial = "a".repeat(40);
const previous = "b".repeat(40);
const current = "c".repeat(40);
const reviewedPath = "src/review.ts";
const changed: Change = {
  path: reviewedPath,
  oldPath: reviewedPath,
  status: "M",
  version: "original-content",
};
const workspace = (changes: Change[], viewed: Viewed) => (
  <ul aria-label="変更ファイル">
    {changes.map((file) => (
      <li key={file.path}>
        {file.path}{" "}
        {viewed.get(file.path) === file.version ? "確認済み" : "要確認"}
      </li>
    ))}
  </ul>
);
function setup(
  props: Partial<React.ComponentProps<typeof ReviewProgress>> = {},
) {
  const from = vi.fn<ReviewScope["from"]>();
  const defaults = {
    session: "session",
    base: initial,
    defaultBase: initial,
    target: current,
    current: reviewedPath,
    changes: [changed],
    unavailableCount: 0,
    children: workspace,
    from,
    ...props,
  };
  const view = render(<ReviewProgress {...defaults} />);
  return { user: userEvent.setup(), from, view, defaults };
}

it("未確認だけを絞っても、新しい版で本文が変わったファイルは再び表示する", async () => {
  const storageKey = 'grove.viewed.["session","' + initial + '"]';
  localStorage.setItem(
    storageKey,
    JSON.stringify([["old.ts", "old"], ["invalid"], false]),
  );
  const { user, view, defaults } = setup();
  await user.click(screen.getByRole("checkbox", { name: "確認済み 0/1" }));
  expect(screen.getByText("src/review.ts 確認済み")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "未確認のみ" }));
  expect(screen.getByText("すべて確認済み")).toBeTruthy();
  expect(screen.queryByText("src/review.ts 確認済み")).toBeNull();
  view.rerender(
    <ReviewProgress
      {...defaults}
      changes={[{ ...changed, version: "new-content" }]}
    />,
  );
  expect(screen.getByText("src/review.ts 要確認")).toBeTruthy();
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "確認済み 0/1" })
      .checked,
  ).toBe(false);
  await user.click(screen.getByRole("checkbox", { name: "確認済み 0/1" }));
  await user.click(screen.getByRole("checkbox", { name: "確認済み 1/1" }));
  expect(screen.getByText("src/review.ts 要確認")).toBeTruthy();
});

it("確認済みの版の保存に失敗したとき比較元を変えず、再試行では選択した版へ進む", async () => {
  localStorage.setItem("grove.lastReview.session", JSON.stringify(previous));
  const flushDraftStorage = vi
    .fn()
    .mockRejectedValueOnce(Error("write failed"));
  vi.stubGlobal("grove", { flushDraftStorage });
  const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
  const { user, from } = setup({ base: previous });
  await user.click(screen.getByRole("button", { name: "前回レビュー以降" }));
  expect(from).toHaveBeenLastCalledWith(previous);
  await user.click(screen.getByRole("button", { name: "すべての変更" }));
  expect(from).toHaveBeenLastCalledWith("");
  const failure = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("Quota full", "QuotaExceededError");
    });
  const finish = () =>
    user.click(
      screen.getByRole("button", { name: "この版をレビュー済みにする" }),
    );
  await finish();
  expect(
    screen.getByText("レビュー完了を記録できません。再試行してください。"),
  ).toBeTruthy();
  expect(flushDraftStorage).not.toHaveBeenCalled();
  expect(from).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem("grove.lastReview.session")).toBe(
    JSON.stringify(previous),
  );

  failure.mockRestore();
  await finish();
  expect(from).toHaveBeenLastCalledWith(current);
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("再起動後に比較元を確認してください"),
  );
  expect(
    screen
      .getByRole("button", { name: "前回レビュー以降" })
      .getAttribute("title"),
  ).toBe(current);
  expect(
    screen.queryByText("レビュー完了を記録できません。再試行してください。"),
  ).toBeNull();
});

it("表示できない変更がある版はまとめて確認済みにできず、固定版は前回比較の続きとして扱わない", async () => {
  localStorage.setItem("grove.lastReview.session", JSON.stringify(previous));
  const { user } = setup({
    base: previous,
    pinnedTarget: true,
    unavailableCount: 1,
  });
  expect(
    screen
      .getByRole("button", { name: "前回レビュー以降" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  expect(
    screen.queryByRole("button", { name: "この版をレビュー済みにする" }),
  ).toBeNull();
  const failure = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("Quota full", "QuotaExceededError");
    });
  await user.click(screen.getByRole("checkbox", { name: "確認済み 0/2" }));
  expect(
    screen.getByText(
      "確認状況を保存できません。この画面を離れると失われます。",
    ),
  ).toBeTruthy();
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "確認済み 1/2" })
      .checked,
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: "未確認のみ" }));
  expect(screen.queryByText("すべて確認済み")).toBeNull();
  failure.mockRestore();
});

it("比較先の版も過去のレビューもない初期画面には完了操作を出さない", () => {
  setup({ target: "", changes: [], current: undefined });
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
});
