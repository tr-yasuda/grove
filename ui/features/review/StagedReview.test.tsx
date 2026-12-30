// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Api } from "../../../src/service.ts";
import { deferred } from "../../../test/deferred.ts";
import type { DiffReviewProps } from "./DiffReview.tsx";
import { ReviewToolbar } from "./ReviewToolbar.tsx";

vi.mock("monaco-editor/nls/lang/ja.js", () => ({}));
vi.mock("./DiffReview.tsx", () => ({
  DiffReview: ({ before, after }: DiffReviewProps) => (
    <>
      <pre aria-label="変更前の本文">{before}</pre>
      <pre aria-label="変更後の本文">{after}</pre>
    </>
  ),
}));

type Listing = Awaited<ReturnType<Api["gitStagedChanges"]>>;
type FileDiff = Awaited<ReturnType<Api["gitStagedFile"]>>;
const head = "a".repeat(40);
const first = {
  path: "bin/install.sh",
  oldPath: "bin/setup.sh",
  status: "R",
  modeChange: { before: "100644", after: "100755" },
};
const second = { path: "settings.ts", oldPath: "settings.ts", status: "M" };

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

function toolbar(session = "review") {
  return (
    <ReviewToolbar
      session={session}
      editing={false}
      split
      old=""
      target=""
      points={[]}
      divide={vi.fn()}
      from={vi.fn()}
      to={vi.fn()}
      open={vi.fn()}
    />
  );
}

async function openStaged(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "ステージ済みの差分" }));
  return screen.getByRole("dialog", { name: "ステージ済みの差分" });
}

it.each([false, true])(
  "競合と表示できないパスを除き、ファイル切替後に前の応答を表示しない（取得エラー %s）",
  async (failed) => {
    const listed = deferred<Listing>();
    const firstDiff = deferred<FileDiff>();
    const invoke = vi.fn(
      async (
        method: string,
        _session: string,
        _request: string,
        path?: string,
      ) => {
        if (method === "gitStagedCommitRecovery") return null;
        if (method === "gitStagedChanges") return listed.promise;
        if (method === "gitStagedFile" && path === first.path) {
          const result = await firstDiff.promise;
          if (failed) throw Error("previous diff unavailable");
          return result;
        }
        if (method === "gitStagedFile" && path === second.path)
          return {
            before: "export const setting = 'old';\n",
            after: "export const setting = 'staged';\n",
          };
        if (method === "gitStagedCancel") return;
        throw Error(method);
      },
    );
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    render(toolbar());
    const dialog = await openStaged(user);
    const staged = within(dialog);
    expect(staged.getByRole("status").textContent).toBe(
      "ステージ済みの一覧を読み込み中…",
    );
    const request = invoke.mock.calls[0][2];
    await act(() =>
      listed.resolve({
        head,
        renameDetectionUnavailable: false,
        files: [
          first,
          second,
          { path: "src/conflict.ts", oldPath: "src/conflict.ts", status: "U" },
          {
            path: "",
            oldPath: "",
            status: "U",
            unsupportedLabel: "src/conflict-\\xff",
          },
          {
            path: "",
            oldPath: "",
            status: "M",
            unsupportedLabel: "src/staged-\\xfe",
          },
        ],
      }),
    );
    expect(staged.getByText(head)).toBeDefined();
    expect(staged.getByText(/一覧取得時のインデックス/)).toBeDefined();
    expect(staged.getByText(/未解決の競合があります/)).toBeDefined();
    expect(staged.getByText("src/conflict.ts")).toBeDefined();
    expect(staged.getByText("src/conflict-\\xff")).toBeDefined();
    expect(staged.getByText("src/staged-\\xfe")).toBeDefined();
    expect(staged.getByText("モード 100644 → 100755")).toBeDefined();
    expect(staged.getByText("差分を読み込み中…")).toBeDefined();
    const files = staged.getByRole<HTMLSelectElement>("combobox", {
      name: "ファイル",
    });
    expect(
      within(files)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["改名 · bin/setup.sh → bin/install.sh", "変更 · settings.ts"]);
    expect(files.value).toBe(first.path);
    await user.selectOptions(files, second.path);
    const view = within(
      await staged.findByRole("region", { name: "ファイルの差分" }),
    );
    expect((await view.findByLabelText("変更後の本文")).textContent).toBe(
      "export const setting = 'staged';\n",
    );
    expect(view.getByLabelText("変更前の本文").textContent).toBe(
      "export const setting = 'old';\n",
    );
    expect(
      invoke.mock.calls.filter(
        ([method]) => method !== "gitStagedCommitRecovery",
      ),
    ).toEqual([
      ["gitStagedChanges", "review", expect.any(String)],
      ["gitStagedFile", "review", request, first.path],
      ["gitStagedFile", "review", request, second.path],
    ]);
    await act(() =>
      firstDiff.resolve({
        before: "old install\n",
        after: "updated install\n",
      }),
    );
    expect(view.getByLabelText("変更後の本文").textContent).toContain(
      "'staged'",
    );
    expect(staged.queryByText("updated install")).toBeNull();
    expect(staged.queryByRole("alert")).toBeNull();
    expect(staged.queryByRole("button", { name: /ステージ|保存/ })).toBeNull();
  },
);

it("一覧と本文の取得に失敗した場合に更新し、消えたファイルから別のファイルへ移る", async () => {
  let generation = 0;
  const invoke = vi.fn(
    async (
      method: string,
      _session: string,
      _request: string,
      path?: string,
    ) => {
      if (method === "gitStagedCommitRecovery") return null;
      if (method === "gitStagedChanges") {
        generation += 1;
        if (generation === 1) throw Error("index read failed");
        return {
          head,
          files:
            generation === 2
              ? [first, second]
              : generation === 3
                ? [second]
                : [],
          renameDetectionUnavailable: generation === 3,
        } satisfies Listing;
      }
      if (method === "gitStagedCancel") return;
      if (method === "gitStagedFile" && path === first.path)
        throw Error("object missing");
      if (method === "gitStagedFile" && path === second.path) return null;
      throw Error(method);
    },
  );
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(toolbar());
  const staged = within(await openStaged(user));
  expect((await staged.findByRole("alert")).textContent).toContain(
    "一覧を読み込めませんでした",
  );
  const refresh = staged.getByRole("button", { name: "一覧を更新" });
  await user.click(refresh);
  expect(await staged.findByText(head)).toBeDefined();
  expect((await staged.findByRole("alert")).textContent).toContain(
    "本文を表示できませんでした",
  );
  const current = invoke.mock.calls.filter(
    ([method]) => method === "gitStagedChanges",
  )[1][2];
  expect(invoke).toHaveBeenCalledWith(
    "gitStagedFile",
    "review",
    current,
    first.path,
  );
  await user.click(refresh);
  expect((await staged.findByRole("alert")).textContent).toContain(
    "差分の一覧が閉じられました",
  );
  expect(staged.getByText(/改名を判定できない/)).toBeDefined();
  const refreshed = invoke.mock.calls.filter(
    ([method]) => method === "gitStagedChanges",
  )[2][2];
  expect(refreshed).not.toBe(current);
  expect(invoke).toHaveBeenCalledWith("gitStagedCancel", "review", current);
  expect(invoke).toHaveBeenCalledWith(
    "gitStagedFile",
    "review",
    refreshed,
    second.path,
  );
  expect(
    staged.getByRole<HTMLSelectElement>("combobox", { name: "ファイル" }).value,
  ).toBe(second.path);
  await user.click(refresh);
  expect(
    await staged.findByText("ステージ済みの変更はありません。"),
  ).toBeDefined();
  expect(staged.queryByRole("combobox")).toBeNull();
  expect(staged.queryByRole("alert")).toBeNull();
});

it.each([false, true])(
  "取得中の一覧を閉じると要求を取り消し、別セッションへ応答を持ち込まない（取得エラー %s）",
  async (failed) => {
    const old = deferred<Listing>();
    const invoke = vi.fn(
      async (method: string, session: string, _request: string) => {
        if (method === "gitStagedCommitRecovery") return null;
        if (method === "gitStagedChanges") {
          if (session !== "review")
            return { head: null, files: [], renameDetectionUnavailable: false };
          const result = await old.promise;
          if (failed) throw Error("previous list unavailable");
          return result;
        }
        if (method === "gitStagedCancel") {
          if (session === "review") throw Error("bridge already closed");
          return;
        }
        throw Error(method);
      },
    );
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    const view = render(toolbar());
    const dialog = await openStaged(user);
    expect(within(dialog).getByRole("status").textContent).toContain(
      "読み込み中",
    );
    const request = invoke.mock.calls[0][2];
    await user.click(
      within(dialog).getByText("閉じる", { selector: "button" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      invoke.mock.calls.find(([method]) => method === "gitStagedCancel"),
    ).toEqual(["gitStagedCancel", "review", request]);
    view.rerender(toolbar("another"));
    const staged = within(await openStaged(user));
    expect(
      await staged.findByText("ステージ済みの変更はありません。"),
    ).toBeDefined();
    await act(() =>
      old.resolve({
        head: "b".repeat(40),
        files: [first],
        renameDetectionUnavailable: false,
      }),
    );
    expect(staged.getByText(/初回コミット前の空の版/)).toBeDefined();
    expect(staged.queryByRole("combobox")).toBeNull();
    expect(staged.queryByRole("alert")).toBeNull();
    expect(
      invoke.mock.calls.filter(([method]) => method === "gitStagedFile"),
    ).toEqual([]);
  },
);
