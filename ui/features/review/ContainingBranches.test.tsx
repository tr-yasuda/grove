// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { ContainingBranches } from "./ContainingBranches.tsx";

const commit = "a".repeat(40);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("ボタンを押すと選択中のコミットを含むローカルとリモート追跡のブランチを表示する", async () => {
  const invoke = vi.fn(async () => ({
    local: ["main"],
    remote: ["origin/main"],
    shallow: false,
  }));
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<ContainingBranches session="review" commit={commit} />);

  expect(invoke).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole("button", { name: "含むブランチを調べる" }),
  );

  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "gitContainingBranches",
    "review",
    commit,
    expect.any(String),
  );
  expect(
    within(
      await screen.findByRole("list", { name: "ローカルブランチ" }),
    ).getByText("main"),
  ).toBeTruthy();
  expect(
    within(
      screen.getByRole("list", { name: "リモート追跡ブランチ" }),
    ).getByText("origin/main"),
  ).toBeTruthy();
});

it("閉じると検索を取り消してボタンにフォーカスを戻し、開き直した結果を古い応答で上書きしない", async () => {
  const earlier = deferred<{
    local: string[];
    remote: string[];
    shallow: boolean;
  }>();
  const retry = { local: ["new-result"], remote: [], shallow: false };
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitCommitHistoryCancel") throw new Error("cancel failed");
    if (method !== "gitContainingBranches") return;
    return invoke.mock.calls.filter(([name]) => name === method).length === 1
      ? earlier.promise
      : retry;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<ContainingBranches session="review" commit={commit} />);

  await user.tab();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("status").textContent).toContain("検索中");
  const searchAgain = screen.getByRole("button", { name: "ブランチを再検索" });
  expect(searchAgain.getAttribute("aria-disabled")).toBe("true");
  await user.click(searchAgain);
  await user.keyboard("{Enter}");
  expect(invoke).toHaveBeenCalledTimes(1);
  const close = screen.getByRole("button", { name: "ブランチの結果を閉じる" });
  await user.click(close);

  const request = invoke.mock.calls.at(0)?.at(3);
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryCancel",
    "review",
    request,
  );
  const start = screen.getByRole("button", { name: "含むブランチを調べる" });
  expect(document.activeElement).toBe(start);
  await user.keyboard("{Enter}");
  await screen.findByText("new-result");

  await act(async () =>
    earlier.resolve({ local: ["old-result"], remote: [], shallow: false }),
  );
  expect(screen.getByText("new-result")).toBeTruthy();
  expect(screen.queryByText("old-result")).toBeNull();
});

it("候補が多いときは表示を抑え、表示していない名前も絞り込める", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      local: Array.from({ length: 100 }, (_, index) => `release/${index}`),
      remote: ["origin/release/99"],
      shallow: false,
    })
    .mockResolvedValueOnce({
      local: ["unfiltered"],
      remote: [],
      shallow: false,
    });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<ContainingBranches session="review" commit={commit} />);

  await user.click(
    screen.getByRole("button", { name: "含むブランチを調べる" }),
  );
  const local = () =>
    within(screen.getByRole("list", { name: "ローカルブランチ" }));
  const remote = () =>
    within(screen.getByRole("list", { name: "リモート追跡ブランチ" }));
  expect(local().getAllByRole("listitem").length).toBeLessThan(100);
  expect(local().queryByText("release/99")).toBeNull();

  await user.type(
    screen.getByRole("searchbox", { name: "ブランチ名で絞り込む" }),
    "RELEASE/99",
  );
  expect(
    local()
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual(["release/99"]);
  expect(
    remote()
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual(["origin/release/99"]);
  expect(invoke).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole("button", { name: "ブランチを再検索" }));
  expect(await screen.findByText("unfiltered")).toBeTruthy();
  expect(
    screen.queryByRole("searchbox", { name: "ブランチ名で絞り込む" }),
  ).toBeNull();
});

it("同じコミットを再検索すると新しい結果に入れ替わり、浅い履歴での空を説明する", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      local: ["before-move"],
      remote: [],
      shallow: false,
    })
    .mockResolvedValueOnce({ local: [], remote: [], shallow: true });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<ContainingBranches session="review" commit={commit} />);

  await user.click(
    screen.getByRole("button", { name: "含むブランチを調べる" }),
  );
  await screen.findByText("before-move");
  expect(screen.queryByText(/浅いクローン/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "ブランチを再検索" }));

  expect(await screen.findByText(/浅いクローン/)).toBeTruthy();
  expect(screen.getAllByText("該当するブランチはありません。")).toHaveLength(2);
  expect(screen.queryByText("before-move")).toBeNull();
  expect(invoke).toHaveBeenNthCalledWith(
    2,
    "gitContainingBranches",
    "review",
    commit,
    expect.any(String),
  );
  expect(invoke.mock.calls[0]?.[3]).not.toBe(invoke.mock.calls[1]?.[3]);
});

it("履歴に戻ると調べていたコミットの検索を取り消し、別のコミットは自動で調べない", async () => {
  const old = deferred<{
    local: string[];
    remote: string[];
    shallow: boolean;
  }>();
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitContainingBranches") return old.promise;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const other = "b".repeat(40);
  const { rerender } = render(
    <ContainingBranches key={commit} session="review" commit={commit} />,
  );

  await user.click(
    screen.getByRole("button", { name: "含むブランチを調べる" }),
  );
  rerender(<ContainingBranches key={other} session="review" commit={other} />);
  const request = invoke.mock.calls.at(0)?.at(3);
  expect(invoke.mock.calls[1]).toEqual([
    "gitCommitHistoryCancel",
    "review",
    request,
  ]);
  await act(async () =>
    old.resolve({ local: ["old-result"], remote: [], shallow: false }),
  );

  expect(invoke).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole("button", { name: "含むブランチを調べる" }),
  ).toBeTruthy();
  expect(screen.queryByText("old-result")).toBeNull();
});

it("検索に失敗しても再検索でき、失敗を空の結果として表示しない", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("git failed"))
    .mockResolvedValueOnce({ local: ["main"], remote: [], shallow: false });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<ContainingBranches session="review" commit={commit} />);

  await user.click(
    screen.getByRole("button", { name: "含むブランチを調べる" }),
  );

  expect((await screen.findByRole("alert")).textContent).toContain(
    "ブランチを検索できませんでした",
  );
  expect(screen.queryByText("該当するブランチはありません。")).toBeNull();
  await user.click(screen.getByRole("button", { name: "ブランチを再検索" }));

  expect(await screen.findByText("main")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("大小文字違いで絞り込んでも取得した全件にページ送りで到達できる", async () => {
  const branches = Array.from({ length: 32 }, (_, index) =>
    [..."abcde"]
      .map((letter, bit) =>
        index & (1 << bit) ? letter.toUpperCase() : letter,
      )
      .join(""),
  );
  const remote = branches.map((branch) => "origin/" + branch);
  const invoke = vi
    .fn()
    .mockResolvedValue({ local: branches, remote, shallow: false });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const localLabel = "ローカルブランチ";
  const remoteLabel = "リモート追跡ブランチ";
  const displayed = (label: string) =>
    within(screen.getByRole("list", { name: label }))
      .getAllByRole("listitem")
      .map((row) => row.textContent);
  render(<ContainingBranches session="review" commit={commit} />);
  await user.click(
    screen.getByRole("button", { name: "含むブランチを調べる" }),
  );
  await screen.findByRole("list", { name: localLabel });

  const localNext = screen.getByRole("button", {
    name: "次のページ（ローカルブランチ）",
  });
  const localPrevious = screen.getByRole("button", {
    name: "前のページ（ローカルブランチ）",
  });
  const remoteNext = screen.getByRole("button", {
    name: "次のページ（リモート追跡ブランチ）",
  });
  expect(displayed(localLabel)).toEqual(branches.slice(0, 20));
  await user.click(localNext);
  expect(displayed(localLabel)).toEqual(branches.slice(20));
  expect(displayed(remoteLabel)).toEqual(remote.slice(0, 20));
  expect(localNext.getAttribute("aria-disabled")).toBe("true");
  await user.click(localPrevious);
  expect(displayed(localLabel)).toEqual(branches.slice(0, 20));
  await user.click(localNext);
  await user.click(remoteNext);
  expect(displayed(remoteLabel)).toEqual(remote.slice(20));

  await user.type(
    screen.getByRole("searchbox", { name: "ブランチ名で絞り込む" }),
    "ABCDE",
  );
  expect(displayed(localLabel)).toEqual(branches.slice(0, 20));
  expect(displayed(remoteLabel)).toEqual(remote.slice(0, 20));
  await user.click(
    screen.getByRole("button", { name: "次のページ（ローカルブランチ）" }),
  );
  expect(displayed(localLabel)).toEqual(branches.slice(20));
  expect(invoke).toHaveBeenCalledTimes(1);
});
