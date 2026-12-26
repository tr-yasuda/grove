// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { PullPanel } from "./PullPanel.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("マージ方式の変更や再取得で確認を解除し、確認済みの方式で一度だけ送信する", async () => {
  const user = userEvent.setup();
  const snapshot = (baseRefName: string) => ({
    repository: "org/repo",
    branch: "feature/日本語",
    head: "a".repeat(40),
    pr: {
      number: 17,
      title: "修正",
      headRefOid: "a".repeat(40),
      baseRefName,
      baseRefOid: "b".repeat(40),
      reviews: [],
    },
    comments: [],
    mergeable: true,
  });
  const next = deferred<ReturnType<typeof snapshot>>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(snapshot("main"))
    .mockReturnValueOnce(next.promise);
  vi.stubGlobal("grove", { invoke });
  render(<PullPanel id="session" disabled={false} />);
  const refresh = screen.getByRole("button", { name: "GitHub から取得" });
  await user.click(refresh);
  const check = screen.getByRole<HTMLInputElement>("checkbox", {
    name: /main/,
  });
  const merge = screen.getByRole<HTMLButtonElement>("button", {
    name: "この版をマージ",
  });
  const method = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "マージ方式",
  });
  expect(check.disabled).toBe(true);
  expect(merge.disabled).toBe(true);
  await user.selectOptions(method, "merge");
  await user.click(check);
  expect(merge.disabled).toBe(false);
  await user.selectOptions(method, "squash");
  expect(check.checked).toBe(false);
  expect(merge.disabled).toBe(true);
  await user.selectOptions(method, "merge");
  expect(check.checked).toBe(false);
  await user.click(check);
  await user.click(refresh);
  expect(check.disabled).toBe(true);
  expect(method.disabled).toBe(true);
  await user.click(check);
  expect(check.checked).toBe(false);
  await act(async () => {
    next.resolve(snapshot("統合先"));
    await next.promise;
  });
  const current = screen.getByRole<HTMLInputElement>("checkbox", {
    name: /統合先/,
  });
  expect(current.checked).toBe(false);
  expect(merge.disabled).toBe(true);
  expect(method.value).toBe("");
  await user.selectOptions(method, "rebase");
  expect(screen.getByRole("checkbox", { name: /rebase/ })).toBe(current);
  await user.click(current);
  expect(merge.disabled).toBe(false);
  invoke.mockRejectedValueOnce(Error("送信結果が不明です"));
  await user.click(merge);
  expect(await screen.findByText(/送信結果が不明です/)).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["githubPull", "session", { kind: "read" }],
    ["githubPull", "session", { kind: "read" }],
    [
      "githubPull",
      "session",
      {
        kind: "merge",
        method: "rebase",
        repository: "org/repo",
        branch: "feature/日本語",
        head: "a".repeat(40),
        number: 17,
        base: "b".repeat(40),
        baseName: "統合先",
      },
    ],
  ]);
});
