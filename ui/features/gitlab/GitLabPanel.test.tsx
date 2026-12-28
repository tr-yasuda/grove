// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { GitLabIssue } from "../../../src/modules/gitlab/client.ts";
import type { GitLabReview } from "../../../src/modules/gitlab/review.ts";
import { deferred } from "../../../test/deferred.ts";
import { GitLabPanel } from "./GitLabPanel.tsx";

const project = "grove/settings";
const alternateProject = "grove/tools";
const currentFinding = "依存先の設定名も変えてください。";
const deletedFinding = "削除した処理の呼び出し元を確認してください。";
const filePatch = "@@ -5 +5 @@\n-old\n+new\n";
const review: GitLabReview = {
  title: "既定値を変更",
  url: "https://gitlab.com/grove/settings/-/merge_requests/7",
  version: {
    base: "a".repeat(40),
    start: "b".repeat(40),
    head: "c".repeat(40),
  },
  files: [
    {
      oldPath: "legacy.ts",
      newPath: "settings.ts",
      status: "renamed",
      patch: filePatch,
    },
    {
      oldPath: "obsolete.ts",
      newPath: "obsolete.ts",
      status: "deleted",
      patch: "@@ -3 +0,0 @@\n-old\n",
    },
    {
      oldPath: "test.ts",
      newPath: "test.ts",
      status: "added",
      patch: null,
    },
    {
      oldPath: "README.md",
      newPath: "README.md",
      status: "modified",
      patch: "@@ -2 +2,2 @@\n+added documentation\n unchanged\n",
    },
  ],
  discussions: [
    {
      id: "current",
      status: "current",
      oldPath: "legacy.ts",
      newPath: "settings.ts",
      location: {
        oldPath: "legacy.ts",
        newPath: "settings.ts",
        lines: [{ marker: "+", newLine: 5, text: "new" }],
      },
      notes: [
        { id: "11", author: "reviewer", body: currentFinding },
        { id: "12", author: "", body: "参照先は README にあります。" },
      ],
      fingerprint: "a".repeat(64),
    },
    {
      id: "deleted",
      status: "current",
      oldPath: "obsolete.ts",
      newPath: "obsolete.ts",
      location: {
        oldPath: "obsolete.ts",
        newPath: "obsolete.ts",
        lines: [{ marker: "-", oldLine: 3, text: "old" }],
      },
      notes: [{ id: "15", author: "reviewer", body: deletedFinding }],
      fingerprint: "b".repeat(64),
    },
    {
      id: "outdated",
      status: "outdated",
      oldPath: "settings.ts",
      newPath: "settings.ts",
      notes: [{ id: "20", author: "", body: "旧版で確認した指摘です。" }],
    },
    {
      id: "unverified",
      status: "unverified",
      notes: [{ id: "21", author: "", body: "行を確認できない指摘です。" }],
    },
    {
      id: "resolved",
      status: "resolved",
      oldPath: "README.md",
      newPath: "README.md",
      location: {
        oldPath: "README.md",
        newPath: "README.md",
        lines: [{ marker: " ", oldLine: 2, newLine: 3, text: "unchanged" }],
      },
      notes: [{ id: "22", author: "", body: "解決した指摘です。" }],
    },
  ],
};

function renderPanel(invoke: (...args: never[]) => unknown, archived = false) {
  const onDraft = vi.fn((_text: string) => true);
  const onClose = vi.fn();
  vi.stubGlobal("grove", { invoke });
  const panel = render(
    <GitLabPanel
      session="work"
      archived={archived}
      onClose={onClose}
      onDraft={onDraft}
    />,
  );
  return { ...panel, onDraft, onClose };
}

const loadButton = () => screen.getByRole("button", { name: "MR を読み込む" });
const addButton = () =>
  screen.getByRole("button", { name: "修正依頼の下書きに追加" });

async function enterNumber(
  user: ReturnType<typeof userEvent.setup>,
  number = "7",
) {
  await user.type(
    await screen.findByRole("textbox", { name: "MR 番号" }),
    number,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("取得先を選び、ファイルの差分と選択できる会話を照合して指摘だけを追加する", async () => {
  const projects = deferred<string[]>();
  const loadingReview = deferred<GitLabReview>();
  const verifying = deferred<string>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(projects.promise)
    .mockReturnValueOnce(loadingReview.promise)
    .mockReturnValueOnce(verifying.promise);
  const { onClose, onDraft } = renderPanel(invoke);
  const user = userEvent.setup();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "GitLab" }),
  );
  expect(screen.getByRole("status").textContent).toBe(
    "作業先の remote を確認中…",
  );
  await act(() => projects.resolve([alternateProject, project]));
  const destination = await screen.findByRole("combobox", {
    name: "取得用 remote のプロジェクト",
  });
  await user.selectOptions(destination, project);
  await enterNumber(user, "!7");
  expect((loadButton() as HTMLButtonElement).disabled).toBe(true);
  await user.clear(screen.getByRole("textbox", { name: "MR 番号" }));
  await enterNumber(user, "9007199254740992");
  expect((loadButton() as HTMLButtonElement).disabled).toBe(true);
  await user.clear(screen.getByRole("textbox", { name: "MR 番号" }));
  await enterNumber(user);
  expect(screen.getByText(review.url)).toBeDefined();
  await user.click(loadButton());
  expect(screen.getByRole("status").textContent).toBe(
    "差分と会話を読み込み中…",
  );
  expect((destination as HTMLSelectElement).disabled).toBe(true);
  await act(() => loadingReview.resolve(review));
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "!7 · 既定値を変更" }),
  );
  expect(
    screen.getByText("一部のファイルのテキスト差分を取得できません。"),
  ).toBeDefined();

  await user.click(screen.getByRole("button", { name: "変更ファイル · 4" }));
  const renamed = screen.getByText("legacy.ts → settings.ts");
  expect(renamed.parentElement?.textContent).toContain("改名");
  const deleted = screen.getByText("obsolete.ts");
  expect(deleted.parentElement?.textContent).toContain("削除");
  const omitted = screen.getByText("test.ts");
  expect(omitted.parentElement?.textContent).toContain("追加");
  expect(screen.getByText("README.md").parentElement?.textContent).toContain(
    "変更",
  );
  await user.click(renamed);
  await user.click(omitted);
  expect((await screen.findByText(/@@ -5 \+5 @@/)).textContent).toBe(filePatch);
  expect(
    await screen.findByText("このファイルのテキスト差分を取得できません。"),
  ).toBeDefined();

  await user.click(screen.getByRole("button", { name: "行の会話 · 5" }));
  const cards = screen.getAllByRole("article");
  const addition = within(cards[0]);
  const deletion = within(cards[1]);
  expect(addition.getByText("変更後 L5")).toBeDefined();
  expect(addition.getByText("+new")).toBeDefined();
  expect(addition.getByText("参照先は README にあります。")).toBeDefined();
  expect(deletion.getByText("変更前 L3")).toBeDefined();
  expect(deletion.getByText("-old")).toBeDefined();
  expect(within(cards[2]).getByText("旧版")).toBeDefined();
  expect(within(cards[3]).getByText("差分の行を確認できません")).toBeDefined();
  expect(within(cards[4]).getByText("解決済み")).toBeDefined();
  expect(within(cards[4]).getByText("unchanged")).toBeDefined();
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect((addButton() as HTMLButtonElement).disabled).toBe(true);
  await user.click(addition.getByRole("checkbox", { name: currentFinding }));
  const deletedCheckbox = deletion.getByRole("checkbox", {
    name: deletedFinding,
  });
  await user.click(deletedCheckbox);
  expect(screen.getByText("2 件選択")).toBeDefined();
  await user.click(deletedCheckbox);
  expect(screen.getByText("1 件選択")).toBeDefined();
  await user.click(addButton());
  expect(screen.getByRole("status").textContent).toBe("選んだ指摘を再確認中…");
  expect((addition.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
  await act(() => verifying.resolve("GitLab MR の指摘"));
  expect(onDraft.mock.calls).toEqual([["GitLab MR の指摘"]]);
  expect(invoke.mock.calls).toEqual([
    ["gitlabProjects", "work"],
    ["gitlabReview", "work", project, 7],
    ["gitlabDraft", "work", project, 7, ["a".repeat(64)], "ja"],
  ]);
  await user.click(screen.getByRole("button", { name: "履歴に戻る" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it.each([
  ["remote", /remote を確認できません/],
  ["unavailable", /MR 番号と公開範囲を確認/],
  ["incomplete", /すべて取得できませんでした/],
  ["changed", /MR の版または会話が変わりました/],
  ["size", /取得上限を超えました/],
  ["draft-size", /選ぶ指摘を減らしてください/],
  ["archived", /アーカイブ済み/],
  ["request", /接続を確認/],
] satisfies [GitLabIssue, RegExp][])(
  "取得時の %s を利用者に表示して取得結果を出さない",
  async (issue, explanation) => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce([project])
      .mockResolvedValueOnce({ issue });
    const { onDraft } = renderPanel(invoke);
    const user = userEvent.setup();
    await enterNumber(user);
    await user.click(loadButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(explanation);
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(onDraft).not.toHaveBeenCalled();
    expect((loadButton() as HTMLButtonElement).disabled).toBe(false);
  },
);

it("remote を持たない作業ツリーで MR の入力を表示しない", async () => {
  const invoke = vi.fn().mockResolvedValue([]);
  renderPanel(invoke);
  expect(await screen.findByText(/取得用 remote を設定すると/)).toBeDefined();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(invoke.mock.calls).toEqual([["gitlabProjects", "work"]]);
});

it("差分の問い合わせに失敗しても、同じ取得先と MR 番号で読み込み直せる", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([project])
    .mockRejectedValueOnce(new Error("IPC"))
    .mockResolvedValueOnce(review);
  renderPanel(invoke);
  const user = userEvent.setup();
  await enterNumber(user);
  await user.click(loadButton());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "接続を確認",
  );
  expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "MR 番号" }).value,
  ).toBe("7");
  expect(screen.getByText(review.url)).toBeDefined();
  await user.click(loadButton());
  expect(
    await screen.findByRole("heading", { name: "!7 · 既定値を変更" }),
  ).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(invoke.mock.calls.slice(1)).toEqual([
    ["gitlabReview", "work", project, 7],
    ["gitlabReview", "work", project, 7],
  ]);
});

it.each([false, true])(
  "remote の照会に失敗した場合は接続先を選べない（IPC 拒否 %s）",
  async (reject) => {
    const invoke = reject
      ? vi.fn().mockRejectedValue(new Error("IPC"))
      : vi.fn().mockResolvedValue({ issue: "remote" });
    renderPanel(invoke);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "remote を確認できません",
    );
    expect(screen.queryByRole("textbox")).toBeNull();
  },
);

it("保存できない指摘は選択を保ち、内容を再照合して追加し直せる", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce("GitLab MR の指摘")
    .mockResolvedValueOnce("GitLab MR の指摘");
  const { onDraft } = renderPanel(invoke);
  onDraft.mockReturnValueOnce(false);
  const user = userEvent.setup();
  await enterNumber(user);
  await user.click(loadButton());
  const finding = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: currentFinding,
  });
  await user.click(finding);
  await user.click(addButton());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "下書きを保存できません",
  );
  expect(finding.checked).toBe(true);
  expect((addButton() as HTMLButtonElement).disabled).toBe(false);
  await user.click(addButton());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(onDraft.mock.calls).toEqual([
    ["GitLab MR の指摘"],
    ["GitLab MR の指摘"],
  ]);
  expect(invoke.mock.calls.slice(2)).toEqual([
    ["gitlabDraft", "work", project, 7, ["a".repeat(64)], "ja"],
    ["gitlabDraft", "work", project, 7, ["a".repeat(64)], "ja"],
  ]);
});

it("下書きの容量を超えたら選択を減らし、同じ MR の指摘を追加できる", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce({ issue: "draft-size" })
    .mockResolvedValueOnce("残した指摘");
  const { onDraft } = renderPanel(invoke);
  const user = userEvent.setup();
  await enterNumber(user);
  await user.click(loadButton());
  await user.click(
    await screen.findByRole("checkbox", { name: currentFinding }),
  );
  const deleted = screen.getByRole<HTMLInputElement>("checkbox", {
    name: deletedFinding,
  });
  await user.click(deleted);
  await user.click(addButton());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "選ぶ指摘を減らしてください",
  );
  expect(deleted.checked).toBe(true);
  expect(deleted.disabled).toBe(false);
  expect(onDraft).not.toHaveBeenCalled();
  await user.click(deleted);
  await user.click(addButton());
  expect(onDraft.mock.calls).toEqual([["残した指摘"]]);
  expect(invoke.mock.calls.slice(2)).toEqual([
    ["gitlabDraft", "work", project, 7, ["a".repeat(64), "b".repeat(64)], "ja"],
    ["gitlabDraft", "work", project, 7, ["a".repeat(64)], "ja"],
  ]);
});

it.each([false, true])(
  "再照合に失敗した選択を送らず、再読み込み後に選び直す（IPC 拒否 %s）",
  async (reject) => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce([project])
      .mockResolvedValueOnce(review);
    if (reject) invoke.mockRejectedValueOnce(new Error("IPC"));
    else invoke.mockResolvedValueOnce({ issue: "changed" });
    invoke.mockResolvedValueOnce({
      ...review,
      title: "更新された MR",
      files: [],
      discussions: [],
    });
    const { onDraft } = renderPanel(invoke);
    const user = userEvent.setup();
    await enterNumber(user);
    await user.click(loadButton());
    const finding = await screen.findByRole<HTMLInputElement>("checkbox", {
      name: currentFinding,
    });
    await user.click(finding);
    await user.click(addButton());
    expect((await screen.findByRole("alert")).textContent).toContain(
      reject ? "接続を確認" : "MR の版または会話が変わりました",
    );
    expect(finding.disabled).toBe(true);
    expect(onDraft).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "MR を再読み込み" }));
    expect(
      await screen.findByRole("heading", { name: "!7 · 更新された MR" }),
    ).toBeDefined();
    expect(screen.getByText("行に結び付いた会話はありません。")).toBeDefined();
    expect(screen.getByText("0 件選択")).toBeDefined();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect((addButton() as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "変更ファイル · 0" }));
    expect(screen.getByText("変更ファイルはありません。")).toBeDefined();
    expect(invoke.mock.calls[3]).toEqual(["gitlabReview", "work", project, 7]);
  },
);

it("アーカイブしたセッションでは MR を閲覧でき、指摘を追加できない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(review);
  renderPanel(invoke, true);
  const user = userEvent.setup();
  await enterNumber(user);
  await user.click(loadButton());
  expect(
    (
      await screen.findByRole<HTMLInputElement>("checkbox", {
        name: currentFinding,
      })
    ).disabled,
  ).toBe(true);
  expect(
    screen.queryByRole("button", { name: "修正依頼の下書きに追加" }),
  ).toBeNull();
  await user.click(screen.getByRole("button", { name: "変更ファイル · 4" }));
  expect(screen.getByText("legacy.ts → settings.ts")).toBeDefined();
  expect(invoke.mock.calls).toEqual([
    ["gitlabProjects", "work"],
    ["gitlabReview", "work", project, 7],
  ]);
});

it("パネルを閉じた後に再照合が完了しても下書きへ追記しない", async () => {
  const verifying = deferred<string>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(review)
    .mockReturnValueOnce(verifying.promise);
  const { onDraft, unmount } = renderPanel(invoke);
  const user = userEvent.setup();
  await enterNumber(user);
  await user.click(loadButton());
  await user.click(
    await screen.findByRole("checkbox", { name: currentFinding }),
  );
  await user.click(addButton());
  expect(screen.getByRole("status").textContent).toBe("選んだ指摘を再確認中…");
  expect(invoke.mock.calls.at(-1)).toEqual([
    "gitlabDraft",
    "work",
    project,
    7,
    ["a".repeat(64)],
    "ja",
  ]);
  unmount();
  await act(() => verifying.resolve("閉じたセッションの指摘"));
  expect(onDraft).not.toHaveBeenCalled();
});
