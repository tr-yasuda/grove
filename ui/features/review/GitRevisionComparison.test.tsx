import { gitRevisionText } from "../../../test/fixtures/gitRevisionText.ts";
// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { Api } from "../../../src/service.ts";
import { deferred } from "../../../test/deferred.ts";
import type { ReadOnlyDiff } from "../editor/ReadOnlyDiff.tsx";
import { GitRevisionComparison } from "./GitRevisionComparison.tsx";

vi.mock("monaco-editor/nls/lang/ja.js", () => ({}));
vi.mock("../editor/monaco.ts", () => ({ language: () => "plaintext" }));
vi.mock("../editor/ReadOnlyDiff.tsx", () => ({
  ReadOnlyDiff: ({
    before,
    after,
    originalLabel,
    modifiedLabel,
  }: ComponentProps<typeof ReadOnlyDiff>) => (
    <>
      <section aria-label={originalLabel}>{before}</section>
      <section aria-label={modifiedLabel}>{after}</section>
    </>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Comparison = Awaited<ReturnType<Api["gitRevisionComparison"]>>;
const before = "a".repeat(40);
const after = "b".repeat(40);
const props = {
  sessionName: "Release",
  openSession: vi.fn(),
  openRecovery: vi.fn(),
  session: "release",
  base: before,
  repository: "/repos/release",
};
const compareButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "比較する" });
const baseChoice = () =>
  screen.getByRole<HTMLSelectElement>("combobox", { name: "比較元" });
const targetChoice = () =>
  screen.getByRole<HTMLSelectElement>("combobox", { name: "比較先" });

it("ブランチとタグの取得に失敗してもコミット ID を訂正して比較できる", async () => {
  const refsUnavailable = deferred<void>();
  const retry = deferred<Comparison>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(() =>
      refsUnavailable.promise.then(() => {
        throw Error("refs unavailable");
      }),
    )
    .mockRejectedValueOnce(Error("unknown base"))
    .mockReturnValueOnce(retry.promise);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<GitRevisionComparison {...props} close={vi.fn()} />);

  expect(screen.getByText("ブランチとタグを読み込み中…")).toBeTruthy();
  await act(async () => refsUnavailable.resolve());
  expect(screen.getByText(/ブランチとタグを取得できませんでした/)).toBeTruthy();
  await user.selectOptions(targetChoice(), "oid");
  const targetId = screen.getByRole<HTMLInputElement>("textbox", {
    name: "比較先のコミット ID",
  });
  await user.type(targetId, "   ");
  expect(compareButton().disabled).toBe(true);
  await user.click(compareButton());
  expect(invoke).toHaveBeenCalledExactlyOnceWith("gitRevisionRefs", "release");

  const baseId = screen.getByRole<HTMLInputElement>("textbox", {
    name: "比較元のコミット ID",
  });
  await user.clear(baseId);
  await user.type(baseId, "deadbeef");
  await user.type(targetId, `${after.slice(0, 8)} `);
  await user.click(compareButton());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "比較を読み込めませんでした",
  );
  expect(invoke).toHaveBeenLastCalledWith(
    "gitRevisionComparison",
    "release",
    "deadbeef",
    "bbbbbbbb",
  );
  expect(screen.queryByRole("combobox", { name: "変更ファイル" })).toBeNull();

  await user.clear(baseId);
  await user.type(baseId, " aaaaaaaa ");
  expect(fireEvent.keyDown(baseId, { key: "Enter", keyCode: 229 })).toBe(false);
  await user.keyboard("{Enter}");
  expect(screen.getByText("コミットを比較中…")).toBeTruthy();
  expect(baseId.disabled).toBe(true);
  expect(targetId.disabled).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith(
    "gitRevisionComparison",
    "release",
    "aaaaaaaa",
    "bbbbbbbb",
  );
  await user.click(compareButton());
  expect(invoke).toHaveBeenCalledTimes(3);

  await act(async () => retry.resolve({ before, after, files: [] }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText(before)).toBeTruthy();
  expect(screen.getByText(after)).toBeTruthy();
  expect(screen.getByText("コミット間に差分はありません。")).toBeTruthy();
});

it("取得できない本文があっても版とファイルを確認し、別のファイルへ移れる", async () => {
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitRevisionRefs")
      return ["refs/tags/v1", "refs/remotes/origin/main"];
    if (method === "gitRevisionComparison") {
      return {
        before,
        after,
        renameDetectionUnavailable: true,
        files: [
          {
            path: "",
            oldPath: "",
            status: "M",
            unsupportedLabel: "src/bad-\\xff",
          },
          { path: "src/missing.txt", oldPath: "src/missing.txt", status: "M" },
          {
            path: "src/install.sh",
            oldPath: "src/install.sh",
            status: "M",
            modeChange: { before: "100644", after: "100755" },
          },
          {
            path: "src-other/notes.txt",
            oldPath: "src-other/notes.txt",
            status: "A",
          },
        ],
      } satisfies Comparison;
    }
    if (method === "gitCommitHistoryCancel") return;
    if (method === "gitRevisionContents") {
      const [session, baseCommit, targetCommit, oldPath, path] = args;
      if (
        session !== "release" ||
        baseCommit !== before ||
        targetCommit !== after
      )
        throw Error("一覧に表示した比較版が指定されていない");
      if (oldPath === "src/missing.txt" && path === "src/missing.txt")
        throw Error("missing object");
      if (oldPath === "src/install.sh" && path === "src/install.sh")
        return gitRevisionText("build --safe\n", "build --safe\n");
      if (oldPath === null && path === "src-other/notes.txt")
        return gitRevisionText(null, "release notes\n");
    }
    throw Error(`予期しない要求 ${method} ${args.join(" ")}`);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<GitRevisionComparison {...props} close={vi.fn()} />);
  await within(baseChoice()).findByRole("option", { name: "v1" });
  await user.selectOptions(baseChoice(), "refs/tags/v1");
  await user.selectOptions(targetChoice(), "refs/remotes/origin/main");
  await user.click(compareButton());
  expect(invoke).toHaveBeenCalledWith(
    "gitRevisionComparison",
    "release",
    "refs/tags/v1",
    "refs/remotes/origin/main",
  );
  expect(await screen.findByText(/改名を判定できませんでした/)).toBeTruthy();
  expect(screen.getByText("src/bad-\\xff")).toBeTruthy();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "本文を表示できませんでした",
  );

  const filter = screen.getByRole("textbox", {
    name: "ファイルまたはフォルダー",
  });
  await user.type(filter, "./src");
  const files = screen.getByRole("combobox", { name: "変更ファイル" });
  expect(
    within(files)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["変更 · src/missing.txt", "変更 · src/install.sh"]);
  await user.selectOptions(files, "src/install.sh");
  expect(screen.getByText("100644 → 100755")).toBeTruthy();
  expect(
    (await screen.findByRole("region", { name: "変更後の本文" })).textContent,
  ).toBe("build --safe\n");
  expect(screen.queryByRole("alert")).toBeNull();

  await user.clear(filter);
  await user.type(filter, "src/no-match");
  expect(screen.getByText("表示できる変更ファイルがありません。")).toBeTruthy();
  expect(screen.queryByText("コミット間に差分はありません。")).toBeNull();
  expect(screen.queryByRole("combobox", { name: "変更ファイル" })).toBeNull();
  await user.clear(filter);
  await user.type(filter, "src-other/notes.txt");
  expect(
    (await screen.findByRole("region", { name: "変更後の本文" })).textContent,
  ).toBe("release notes\n");
  expect(
    screen.getByRole("region", { name: "比較元にファイルなし" }).textContent,
  ).toBe("");
});

it("比較中に閉じて別の作業先を開いても、先の比較結果が混ざらない", async () => {
  const staleRefs = deferred<string[]>();
  const staleComparison = deferred<Comparison>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(staleRefs.promise)
    .mockReturnValueOnce(staleComparison.promise)
    .mockResolvedValueOnce(["refs/heads/topic"])
    .mockResolvedValueOnce({
      before: after,
      after,
      files: [],
    } satisfies Comparison);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const close = vi.fn();
  const first = render(<GitRevisionComparison {...props} close={close} />);
  await user.click(compareButton());
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(close).toHaveBeenCalledTimes(1);
  first.unmount();

  render(
    <GitRevisionComparison
      session="topic"
      sessionName="Topic"
      openSession={vi.fn()}
      openRecovery={vi.fn()}
      base={after}
      repository="/repos/topic"
      close={vi.fn()}
    />,
  );
  await within(targetChoice()).findByRole("option", { name: "topic" });
  await user.selectOptions(targetChoice(), "refs/heads/topic");
  await user.click(compareButton());
  expect(
    await screen.findByText("コミット間に差分はありません。"),
  ).toBeTruthy();

  await act(async () => {
    staleRefs.resolve(["refs/heads/deprecated"]);
    staleComparison.resolve({ before, after, files: [] });
  });
  expect(screen.getByText("/repos/topic")).toBeTruthy();
  expect(screen.getAllByText(after)).toHaveLength(2);
  expect(screen.queryByText(before)).toBeNull();
  expect(
    within(targetChoice()).queryByRole("option", { name: "deprecated" }),
  ).toBeNull();
  expect(invoke.mock.calls).toEqual([
    ["gitRevisionRefs", "release"],
    ["gitRevisionComparison", "release", before, "HEAD"],
    ["gitRevisionRefs", "topic"],
    ["gitRevisionComparison", "topic", after, "refs/heads/topic"],
  ]);
});

it("改名前後のパスを使って改行差を示し、遅れた読み取りエラーを削除ファイルに表示しない", async () => {
  const staleFile = deferred<void>();
  const pendingError = staleFile.promise.then(() => {
    throw Error("previous file missing");
  });
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitRevisionRefs") return [];
    if (method === "gitRevisionComparison")
      return {
        before,
        after,
        files: [
          { oldPath: "old.txt", path: "renamed.txt", status: "R" },
          { oldPath: "stale.txt", path: "stale.txt", status: "M" },
          { oldPath: "deleted.txt", path: "deleted.txt", status: "D" },
        ],
      } satisfies Comparison;
    if (method === "gitCommitHistoryCancel") return;
    if (method === "gitRevisionContents") {
      const [, , , oldPath, path] = args;
      if (oldPath === "old.txt" && path === "renamed.txt")
        return gitRevisionText("rule\r\n", "rule\n");
      if (oldPath === "stale.txt" && path === "stale.txt") return pendingError;
      if (oldPath === "deleted.txt" && path === null)
        return gitRevisionText("removed\n", null);
    }
    throw Error("Unexpected call " + method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<GitRevisionComparison {...props} close={vi.fn()} />);
  await user.click(compareButton());
  const files = await screen.findByRole("combobox", { name: "変更ファイル" });
  expect(
    within(files).getByRole("option", { name: "改名 · old.txt → renamed.txt" }),
  ).toBeTruthy();
  expect(
    await screen.findByText(
      "本文の違いは改行コードだけです。差分欄では改行コードをそろえて表示します。",
    ),
  ).toBeTruthy();
  await user.selectOptions(files, "stale.txt");
  expect(screen.getByText("読み込み中…")).toBeTruthy();
  await user.selectOptions(files, "deleted.txt");
  expect(
    (await screen.findByRole("region", { name: "変更前の本文" })).textContent,
  ).toBe("removed\n");
  expect(
    screen.getByRole("region", { name: "比較先にファイルなし" }).textContent,
  ).toBe("");
  await act(async () => staleFile.resolve());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("region", { name: "変更前の本文" }).textContent).toBe(
    "removed\n",
  );
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitRevisionContents"),
  ).toEqual([
    [
      "gitRevisionContents",
      "release",
      before,
      after,
      "old.txt",
      "renamed.txt",
      expect.any(String),
    ],
    [
      "gitRevisionContents",
      "release",
      before,
      after,
      "stale.txt",
      "stale.txt",
      expect.any(String),
    ],
    [
      "gitRevisionContents",
      "release",
      before,
      after,
      "deleted.txt",
      null,
      expect.any(String),
    ],
  ]);
});

it("片側だけのコミットを開いて両方向を調べ、閉じると元の比較条件が残る", async ({
  onTestFinished,
}) => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  });
  const ref = "refs/heads/incoming";
  const invoke = vi.fn(async (method: string) => {
    if (method === "gitRevisionRefs") return [ref];
    if (method === "gitExclusiveCommits")
      return { before, after, commits: [], shallow: false, next: null };
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<GitRevisionComparison {...props} close={vi.fn()} />);
  await within(targetChoice()).findByRole("option", { name: /incoming/ });
  await user.selectOptions(targetChoice(), ref);
  const open = screen.getByRole("button", { name: "片側だけのコミット" });
  await user.click(open);
  const dialog = await screen.findByRole("dialog", {
    name: "片側だけのコミット",
  });
  expect(invoke).toHaveBeenCalledWith(
    "gitExclusiveCommits",
    "release",
    before,
    ref,
    "after",
    null,
    expect.any(String),
  );
  await user.click(within(dialog).getByRole("button", { name: "比較元のみ" }));
  await user.click(within(dialog).getByRole("button", { name: "比較先のみ" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitExclusiveCommits",
    "release",
    before,
    after,
    "after",
    null,
    expect.any(String),
  );
  await user.click(within(dialog).getByText("閉じる", { selector: "button" }));
  expect(dialog.isConnected).toBe(false);
  expect(targetChoice().value).toBe(ref);
});
