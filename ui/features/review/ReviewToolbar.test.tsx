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

it("表示形式、比較の両端、エディターで開く対象はそれぞれ選んだ値だけを更新する", async () => {
  const user = userEvent.setup();
  const divide = vi.fn();
  const from = vi.fn();
  const to = vi.fn();
  const open = vi.fn();
  const props = {
    editing: false,
    current: "notes.ts",
    base: "starting",
    worktree: "latest",
    split: true,
    old: "",
    target: "",
    tip: { hash: "branch-tip", name: "feature/ledger-reconciliation" },
    points: [
      { rev: "checkpoint", label: "Before", time: Date.UTC(2026, 11, 26) },
    ],
    divide,
    from,
    to,
    open,
  };
  const { rerender } = render(<ReviewToolbar {...props} />);
  expect(
    screen.getByRole("option", {
      name: "branch- · feature/ledger-reconciliation",
    }),
  ).toBeTruthy();
  expect(screen.getAllByRole("option", { name: /^checkpo · / })).toHaveLength(
    2,
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "比較元" }),
    "branch-tip",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "比較先" }),
    "checkpoint",
  );
  await user.click(screen.getByRole("button", { name: "統合表示" }));
  await user.click(screen.getByRole("button", { name: "左右に並べる" }));
  await user.click(screen.getByRole("button", { name: "エディターで開く" }));
  expect(from).toHaveBeenCalledExactlyOnceWith("branch-tip");
  expect(to).toHaveBeenCalledExactlyOnceWith("checkpoint");
  expect(divide.mock.calls).toEqual([[false], [true]]);
  expect(open).toHaveBeenCalledExactlyOnceWith("notes.ts");

  rerender(<ReviewToolbar {...props} editing />);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("button", { name: "統合表示" })).toBeNull();
  expect(screen.getByText("notes.ts")).toBeTruthy();
});

it("固定版のレビューでは部分操作を表示せず、作業ツリーへ戻せば選択した版で開く", async () => {
  const user = userEvent.setup();
  const props = {
    editing: false,
    session: "review",
    current: "rules.ts",
    base: "base",
    worktree: "snapshot",
    partial: { session: "review", refresh: vi.fn() },
    conflictResolution: {
      session: "review",
      cwd: "/trees/review",
      canStage: () => true,
      refresh: vi.fn(),
    },
    split: true,
    old: "",
    points: [],
    divide: vi.fn(),
    from: vi.fn(),
    to: vi.fn(),
    open: vi.fn(),
  };
  const invoke = vi.fn(async (method: string) => {
    if (method === "partialPaths") return ["rules.ts"];
    if (method === "partialPreview")
      return { token: "snapshot", hunks: [{ patch: "changed rule" }] };
  });
  vi.stubGlobal("grove", { invoke });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const view = render(<ReviewToolbar {...props} target="checkpoint" />);
  try {
    expect(screen.getByRole("button", { name: "影響範囲" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Git の競合" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "部分操作" })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    view.rerender(<ReviewToolbar {...props} target="" />);
    await user.click(screen.getByRole("button", { name: "部分操作" }));
    expect(await screen.findByText("changed rule")).toBeTruthy();
    expect(invoke.mock.calls).toEqual([
      ["partialLast", "review"],
      ["partialPaths", "review", "snapshot"],
      ["partialPreview", "review", "rules.ts", "snapshot"],
    ]);
  } finally {
    view.unmount();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  }
});
