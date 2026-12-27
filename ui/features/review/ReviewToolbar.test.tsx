// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewToolbar } from "./ReviewToolbar.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("作業ツリーとステージの内容が異なる間はコミット前の確認方法を表示する", () => {
  const props = {
    editing: false,
    session: "review",
    split: true,
    old: "",
    target: "",
    points: [],
    divide: vi.fn(),
    from: vi.fn(),
    to: vi.fn(),
    open: vi.fn(),
  };
  const { rerender } = render(<ReviewToolbar {...props} stagedChangesDiffer />);
  expect(screen.getByRole("status").textContent).toContain(
    "コミット前に「ステージ済みの差分」を開いて確認してください。",
  );
  expect(
    screen.getByRole("button", { name: "ステージ済みの差分" }),
  ).toBeTruthy();
  rerender(<ReviewToolbar {...props} stagedChangesDiffer={false} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("再表示したコメントの対象版がセッションのチェックポイントになくても表示する", () => {
  render(
    <ReviewToolbar
      editing={false}
      split
      base="initial-base"
      worktree="latest"
      old="older-branch"
      target="older-target"
      points={[]}
      divide={vi.fn()}
      from={vi.fn()}
      to={vi.fn()}
      open={vi.fn()}
    />,
  );
  const revisions = screen.getAllByRole<HTMLSelectElement>("combobox");
  expect(revisions.map((select) => select.value)).toEqual([
    "older-branch",
    "older-target",
  ]);
});

it.for([
  { scenario: "差分を開く", unavailable: false },
  { scenario: "差分表示の読み込みに失敗しても閉じられる", unavailable: true },
])(
  "レビューの比較を動かさず stash のコミット ID を指定して$scenario",
  async ({ unavailable }, { onTestFinished }) => {
    vi.resetModules();
    vi.doMock("./DiffReview.tsx", () => {
      if (unavailable) throw Error("missing chunk");
      return {
        DiffReview: ({ after }: { after: string }) => <pre>{after}</pre>,
      };
    });
    onTestFinished(() => {
      vi.doUnmock("./DiffReview.tsx");
    });
    const { ReviewToolbar: Toolbar } = await import("./ReviewToolbar.tsx");
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) {
        this.open = true;
      },
      close(this: HTMLDialogElement) {
        this.open = false;
      },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    });
    const oid = "a".repeat(64);
    const invoke = vi
      .fn()
      .mockResolvedValueOnce([
        {
          oid,
          selector: "stash@{0}",
          subject: "On main: saved draft",
          createdAt: "2026-12-27T12:00:00+09:00",
        },
      ])
      .mockResolvedValueOnce({
        staged: [{ path: "rules.txt", oldPath: "rules.txt", status: "M" }],
        unstaged: [],
        untracked: [],
      })
      .mockResolvedValueOnce({
        before: "saved rule\r\n",
        after: "saved rule\n",
      })
      .mockResolvedValue(undefined);
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    const open = vi.fn();
    const from = vi.fn();
    const to = vi.fn();
    render(
      <Toolbar
        editing={false}
        session="review"
        split
        old="review-base"
        target="review-target"
        points={[]}
        divide={vi.fn()}
        from={from}
        to={to}
        open={open}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Git stash" }));
    const modal = within(screen.getByRole("dialog", { name: "Git stash" }));
    await user.selectOptions(
      modal.getByRole("combobox", { name: "stash" }),
      await modal.findByRole("option", { name: /saved draft/ }),
    );
    const preview = unavailable
      ? await modal.findByRole("alert")
      : await modal.findByText("saved rule");
    expect(preview.textContent).toContain(
      unavailable ? "差分表示を読み込めませんでした" : "saved rule",
    );
    expect(modal.getByText("変更前 CRLF · BOM なし")).toBeTruthy();
    expect(modal.getByText("変更後 LF · BOM なし")).toBeTruthy();
    expect(modal.getByText("件数は本文の変更箇所を示します。")).toBeTruthy();
    const request: unknown = invoke.mock.calls[1][3];
    expect(request).toEqual(expect.any(String));
    expect(invoke.mock.calls).toEqual([
      ["gitStashList", "review"],
      ["gitStashChanges", "review", oid, request],
      ["gitStashFile", "review", oid, "staged", "rules.txt", request],
    ]);
    expect(from).not.toHaveBeenCalled();
    expect(to).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    await user.click(
      modal.getAllByRole("button", { name: /^閉じる$/ }).at(-1)!,
    );
    expect(invoke).toHaveBeenLastCalledWith(
      "gitStashCancel",
      "review",
      request,
    );
  },
);
