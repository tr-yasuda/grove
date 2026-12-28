// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { GitStash } from "./GitStash.tsx";

vi.mock("./DiffReview.tsx", () => ({
  DiffReview: ({ before, after }: { before: string; after: string }) => (
    <div>
      <pre aria-label="変更前の本文">{before}</pre>
      <pre aria-label="変更後の本文">{after}</pre>
    </div>
  ),
}));
vi.mock("monaco-editor/nls/lang/ja.js", () => ({}));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const saved = {
  oid: "a".repeat(40),
  selector: "stash@{0}",
  subject: "Saved billing work",
  createdAt: "2026-12-26T12:00:00+09:00",
};
const another = {
  oid: "b".repeat(40),
  selector: "stash@{0}",
  subject: "Another draft",
  createdAt: "",
};

async function openStash() {
  render(<GitStash session="review" />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Git stash" }));
  const dialog = within(screen.getByRole("dialog", { name: "Git stash" }));
  return { user, dialog };
}

it("一覧の取得に失敗した後も更新でき、空の一覧からは差分を照会しない", async () => {
  const pending = deferred<unknown>();
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("listing failed"))
    .mockReturnValueOnce(pending.promise);
  vi.stubGlobal("grove", { invoke });
  const { user, dialog } = await openStash();
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "stash 一覧を読み込めませんでした",
  );
  const refresh = dialog.getByRole<HTMLButtonElement>("button", {
    name: "一覧を更新",
  });
  await user.click(refresh);
  expect(dialog.getByText("stash 一覧を読み込み中…")).toBeTruthy();
  expect(refresh.disabled).toBe(true);
  await act(async () => pending.resolve([]));
  expect(
    dialog.getByText("このリポジトリに stash はありません。"),
  ).toBeTruthy();
  expect(
    dialog.getByRole<HTMLSelectElement>("combobox", { name: "stash" }).disabled,
  ).toBe(true);
  expect(invoke.mock.calls).toEqual([
    ["gitStashList", "review"],
    ["gitStashList", "review"],
  ]);
});

it("stash 番号が移動しても同じコミットを選び、削除されたら差分を閉じる", async () => {
  const lists = vi
    .fn()
    .mockResolvedValueOnce([saved])
    .mockResolvedValueOnce([another, { ...saved, selector: "stash@{1}" }])
    .mockResolvedValueOnce([another]);
  const stale = deferred<unknown>();
  const current = deferred<unknown>();
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitStashList") return lists();
    if (method === "gitStashChanges") {
      const earlier =
        invoke.mock.calls.filter(([command]) => command === "gitStashChanges")
          .length === 1;
      return earlier ? stale.promise : current.promise;
    }
    if (method === "gitStashCancel") return;
    throw Error("Unexpected call " + method);
  });
  vi.stubGlobal("grove", { invoke });
  const { user, dialog } = await openStash();
  const choice = dialog.getByRole<HTMLSelectElement>("combobox", {
    name: "stash",
  });
  await user.selectOptions(
    choice,
    await dialog.findByRole("option", { name: /Saved billing work/ }),
  );
  expect(dialog.getByText("変更一覧を読み込み中…")).toBeTruthy();
  const firstRequest = invoke.mock.calls.find(
    ([method]) => method === "gitStashChanges",
  )?.[3];
  const refresh = dialog.getByRole("button", { name: "一覧を更新" });
  await user.click(refresh);
  expect(choice.value).toBe("stash@{1}");
  expect(dialog.getByText(saved.oid)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("gitStashCancel", "review", firstRequest);
  await act(async () => stale.resolve(null));
  expect(dialog.queryByRole("alert")).toBeNull();
  await act(async () =>
    current.resolve({ staged: [], unstaged: [], untracked: [] }),
  );
  expect(await dialog.findByText("この区分に変更はありません。")).toBeTruthy();
  await user.click(refresh);
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "stash は一覧から削除されました",
  );
  expect(dialog.queryByText(saved.oid)).toBeNull();
  expect(choice.value).toBe("");
  expect(
    invoke.mock.calls
      .filter(([method]) => method === "gitStashChanges")
      .map(([, session, oid]) => [session, oid]),
  ).toEqual([
    ["review", saved.oid],
    ["review", saved.oid],
  ]);
});

it("区分ごとのパスを選択し、取得できない本文を取り違えない", async () => {
  const path = "new name\u{e0001}.txt";
  const oldPath = "old  name.txt";
  const missing = deferred<unknown>();
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitStashList") return [another];
    if (method === "gitStashChanges")
      return {
        staged: [],
        unstaged: [
          { path: "image.bin", oldPath: "image.bin", status: "M" },
          { path, oldPath, status: "R" },
          { path: "same.txt", oldPath: "same.txt", status: "M" },
          {
            path: "",
            oldPath: "",
            status: "M",
            unsupportedLabel: "name-\\xff",
          },
        ],
        untracked: [{ path: "extra.txt", oldPath: "extra.txt", status: "A" }],
      };
    if (method === "gitStashCancel") return;
    if (method === "gitStashFile") {
      const [, , group, file] = args;
      if (group === "untracked" && file === "extra.txt") return missing.promise;
      if (group === "unstaged") {
        if (file === "image.bin") throw Error("binary");
        if (file === path)
          return { before: "\uFEFFLine 1\nLine 2\r\n", after: "No newline" };
        if (file === "same.txt")
          return { before: "Before\n", after: "Same format\n" };
      }
    }
    throw Error("Unexpected call " + method);
  });
  vi.stubGlobal("grove", { invoke });
  const { user, dialog } = await openStash();
  await user.selectOptions(
    dialog.getByRole("combobox", { name: "stash" }),
    await dialog.findByRole("option", { name: /Another draft/ }),
  );
  expect(dialog.queryByRole("time")).toBeNull();
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "差分を表示できませんでした。",
  );
  const files = dialog.getByRole("combobox", { name: "ファイル" });
  expect(dialog.getByText("name-\\xff")).toBeTruthy();
  expect(within(files).getAllByRole("option")).toHaveLength(3);
  const renamed = within(files).getByRole("option", {
    name: "改名 · old\\u0020\\u0020name.txt → new\\u0020name\\u{e0001}.txt",
  });
  await user.selectOptions(files, renamed);
  expect((await dialog.findByLabelText("変更後の本文")).textContent).toBe(
    "No newline",
  );
  expect(dialog.getByText("変更前 改行が混在 · BOM あり")).toBeTruthy();
  expect(dialog.getByText("変更後 改行なし · BOM なし")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "gitStashFile",
    "review",
    another.oid,
    "unstaged",
    path,
    expect.any(String),
  );
  await user.selectOptions(files, "same.txt");
  expect((await dialog.findByLabelText("変更後の本文")).textContent).toBe(
    "Same format\n",
  );
  expect(dialog.queryByLabelText("本文の形式")).toBeNull();
  await user.click(dialog.getByRole("button", { name: "未ステージ (4)" }));
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitStashFile"),
  ).toHaveLength(3);
  await user.click(dialog.getByRole("button", { name: "未追跡 (1)" }));
  expect(dialog.getByText("未追跡ファイルの追加")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "gitStashFile",
    "review",
    another.oid,
    "untracked",
    "extra.txt",
    expect.any(String),
  );
  await act(async () => missing.resolve(null));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "stash は一覧から削除されました",
  );
  expect(dialog.queryByLabelText("変更後の本文")).toBeNull();
});

it("変更一覧が読めなければ更新を促し、取得時点で消えた stash には再選択を促す", async () => {
  const changes = vi
    .fn()
    .mockRejectedValueOnce(Error("changes unavailable"))
    .mockResolvedValueOnce(null);
  const invoke = vi.fn(async (method: string) => {
    if (method === "gitStashList") return [saved];
    if (method === "gitStashChanges") return changes();
  });
  vi.stubGlobal("grove", { invoke });
  const { user, dialog } = await openStash();
  await user.selectOptions(
    dialog.getByRole("combobox", { name: "stash" }),
    await dialog.findByRole("option", { name: /Saved billing work/ }),
  );
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "stash の変更一覧を読み込めませんでした",
  );
  await user.click(dialog.getByRole("button", { name: "一覧を更新" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "stash は一覧から削除されました",
  );
  expect(dialog.queryByRole("combobox", { name: "ファイル" })).toBeNull();
});
