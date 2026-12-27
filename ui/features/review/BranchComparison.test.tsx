// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BranchComparison } from "./BranchComparison.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("古いブランチの検索が最後に完了しても現在の作業ツリーだけを比較する", async () => {
  const older = deferred<unknown>();
  const latest = deferred<unknown>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(latest.promise);
  vi.stubGlobal("grove", { invoke });
  const compare = vi.fn();
  const pane = render(
    <BranchComparison sessionId="alpha" name="main" compare={compare} />,
  );
  pane.rerender(
    <BranchComparison sessionId="bravo" name="main" compare={compare} />,
  );
  expect(invoke).toHaveBeenLastCalledWith("branch", "bravo", "main");
  expect(screen.queryByRole("button")).toBeNull();
  const tip = { hash: "a".repeat(40), subject: "bravo commit" };
  await act(async () => {
    latest.resolve(tip);
  });
  await act(async () => {
    older.resolve({ hash: "b".repeat(40), subject: "old commit" });
  });
  expect(screen.queryByText(/old commit/)).toBeNull();
  fireEvent.click(screen.getByRole("button"));
  expect(compare).toHaveBeenCalledExactlyOnceWith({ ...tip, name: "main" });
});

it("ブランチが削除されたらエラーを表示し、選び直した比較ボタンへフォーカスを戻す", async () => {
  const success = deferred<unknown>();
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("branch removed"))
    .mockReturnValueOnce(success.promise);
  vi.stubGlobal("grove", { invoke });
  const compare = vi.fn();
  const pane = (branch: string) => (
    <dialog open tabIndex={-1}>
      <BranchComparison sessionId="alpha" name={branch} compare={compare} />
    </dialog>
  );
  const view = render(pane("removed"));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Error: branch removed",
  );
  expect(compare).not.toHaveBeenCalled();
  view.rerender(pane("current"));
  expect(screen.queryByRole("alert")).toBeNull();
  screen.getByRole("dialog").focus();
  await act(async () =>
    success.resolve({ hash: "a".repeat(40), subject: "Updated rules" }),
  );
  expect(screen.getByText(/current · aaaaaaaaaaaa/)).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "作業ツリーと比較" }),
  );
});
