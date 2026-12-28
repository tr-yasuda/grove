// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Api } from "../../../src/service.ts";
import { deferred } from "../../../test/deferred.ts";
import { getDraft } from "../editor/drafts.ts";
import { WorkingConflicts } from "./WorkingConflicts.tsx";

vi.mock("../editor/drafts.ts", () => ({ getDraft: vi.fn() }));

beforeEach(() => {
  vi.mocked(getDraft).mockReset();
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

type Listing = Awaited<ReturnType<Api["conflictPaths"]>>;
type Preview = Awaited<ReturnType<Api["conflictFile"]>>;

const list = (...paths: string[]): Listing => ({ paths, unsupportedPaths: [] });
const deletion = {
  working: { kind: "missing" },
  stages: [{ number: 3, mode: "100644", oid: "a".repeat(40), text: "" }],
  token: "approved-deletion",
  block: undefined,
  stagedMode: undefined,
} satisfies Preview;
const savedResolution = {
  working: {
    kind: "text",
    text: "保存された解消内容\n",
    mode: "100755",
    version: [1, 2, 0o100755, 3, 4],
  },
  stages: [{ number: 2, mode: "100644", oid: "b".repeat(40), text: "ours\n" }],
  token: "saved-version",
  block: undefined,
  stagedMode: "100755",
} satisfies Preview;

const dialog = () => screen.getByRole("dialog", { name: "Git の競合" });
const button = (name: string) =>
  within(dialog()).getByRole<HTMLButtonElement>("button", { name });
const findButton = (name: string) =>
  within(dialog()).findByRole<HTMLButtonElement>("button", { name });
const stageCalls = (invoke: ReturnType<typeof vi.fn>) =>
  invoke.mock.calls.filter(([method]) => method === "stageConflict");

function showConflicts(
  invoke: ReturnType<typeof vi.fn>,
  current?: string,
  canStage = () => true,
) {
  vi.stubGlobal("grove", { invoke });
  const open = vi.fn();
  const refresh = vi.fn();
  render(
    <WorkingConflicts
      session="review"
      cwd="/trees/review"
      current={current}
      open={open}
      refresh={refresh}
      canStage={canStage}
    />,
  );
  return { open, refresh, user: userEvent.setup() };
}

it("競合を再取得すると、遅れて届いた一覧や以前のファイル本文を表示しない", async () => {
  const oldListing = deferred<Listing>();
  const oldFile = deferred<Preview>();
  const invoke = vi
    .fn(async (method: string, session: string, path?: string) => {
      expect(session).toBe("review");
      if (method === "conflictPaths") return list("one.txt", "two.txt");
      if (method === "conflictFile" && path === "one.txt")
        return oldFile.promise;
      if (method === "conflictFile" && path === "two.txt") return deletion;
      throw Error(`予期しない要求 ${method} ${path}`);
    })
    .mockReturnValueOnce(oldListing.promise);
  const { user } = showConflicts(invoke);
  await user.click(screen.getByRole("button", { name: "Git の競合" }));
  expect(within(dialog()).getByText("読み込み中…")).toBeTruthy();
  await user.click(button("競合を再取得"));
  const files = await within(dialog()).findByRole<HTMLSelectElement>(
    "combobox",
    { name: "競合ファイル" },
  );
  expect(within(dialog()).getByText("ファイルを読み込み中…")).toBeTruthy();
  await user.selectOptions(files, "two.txt");
  const index = await within(dialog()).findByRole("region", {
    name: "Git インデックスの版",
  });
  expect(within(index).getByText("ファイルなし")).toBeTruthy();
  await user.selectOptions(
    within(dialog()).getByRole("combobox", { name: "比較する版" }),
    "3",
  );
  expect(within(index).getByText("空のファイル")).toBeTruthy();

  await act(async () => {
    oldListing.resolve(list("closed.txt"));
    oldFile.resolve(savedResolution);
  });
  expect(files.value).toBe("two.txt");
  expect(
    within(files)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["one.txt", "two.txt"]);
  expect(
    within(dialog()).queryByText(savedResolution.working.text.trim()),
  ).toBeNull();
  expect(stageCalls(invoke)).toEqual([]);
});

it("一覧の取得に失敗すると再取得でき、操作できないパスや本文がある場合は競合なしと表示しない", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("index unavailable"))
    .mockResolvedValueOnce({ paths: [], unsupportedPaths: ["bad-\\xff"] })
    .mockResolvedValueOnce(list("link"))
    .mockRejectedValueOnce(Error("preview unavailable"))
    .mockResolvedValueOnce(list("link"))
    .mockResolvedValueOnce({
      working: { kind: "unsupported" },
      stages: [
        { number: 2, mode: "120000", oid: "c".repeat(40), text: undefined },
      ],
      block: "unsupported",
      stagedMode: undefined,
      token: undefined,
    } satisfies Preview);
  const { user } = showConflicts(invoke);
  await user.click(screen.getByRole("button", { name: "Git の競合" }));
  expect((await within(dialog()).findByRole("alert")).textContent).toContain(
    "index unavailable",
  );
  await user.click(button("競合を再取得"));
  expect(await within(dialog()).findByText("bad-\\xff")).toBeTruthy();
  expect(within(dialog()).queryByText("未解消の競合はありません。")).toBeNull();
  expect(
    within(dialog()).queryByRole("combobox", { name: "競合ファイル" }),
  ).toBeNull();
  await user.click(button("競合を再取得"));
  expect((await within(dialog()).findByRole("alert")).textContent).toContain(
    "preview unavailable",
  );
  await user.click(button("競合を再取得"));
  expect(
    await within(dialog()).findByText(
      "このファイルはセッションのターミナルで確認して解消してください。",
    ),
  ).toBeTruthy();
  expect(within(dialog()).getAllByText("本文を表示できません。")).toHaveLength(
    2,
  );
  expect(within(dialog()).getByText("120000")).toBeTruthy();
  expect(button("解消内容を確認").disabled).toBe(true);
  await user.click(button("解消内容を確認"));
  expect(stageCalls(invoke)).toEqual([]);
});

it("保存済み本文の確認後に復旧用の下書きが変わると、ステージ前に止めて保存を求める", async () => {
  const invoke = vi.fn(
    async (method: string, _session: string, path?: string) => {
      if (method === "conflictPaths") return list("other.sh", "release.sh");
      if (method === "conflictFile" && path === "release.sh")
        return savedResolution;
      if (method === "stageConflict" && path === "release.sh") return;
      throw Error(`予期しない要求 ${method} ${path}`);
    },
  );
  vi.mocked(getDraft)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({
      key: '["review","release.sh"]',
      base: savedResolution.working.text,
      text: "保存していない下書き\n",
      time: 0,
    })
    .mockRejectedValueOnce(Error("storage unavailable"));
  const { open, refresh, user } = showConflicts(invoke, "release.sh");
  await user.click(screen.getByRole("button", { name: "Git の競合" }));
  expect(
    (
      await within(dialog()).findByRole<HTMLSelectElement>("combobox", {
        name: "競合ファイル",
      })
    ).value,
  ).toBe("release.sh");
  await user.click(await findButton("解消内容を確認"));
  expect(
    await within(dialog()).findByText(
      "release.sh の表示中の保存済み本文をステージしますか？",
    ),
  ).toBeTruthy();
  expect(
    within(dialog()).getByText("ステージするモード · 実行可能 (100755)"),
  ).toBeTruthy();
  await user.click(button("ステージして解消"));
  expect(stageCalls(invoke)).toEqual([]);
  expect((await within(dialog()).findByRole("alert")).textContent).toContain(
    "下書きを確認し、解消内容を保存",
  );
  expect(
    within(dialog()).queryByRole("button", { name: "ステージして解消" }),
  ).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  expect(getDraft).toHaveBeenNthCalledWith(2, '["review","release.sh"]');
  await user.click(button("解消内容を確認"));
  await waitFor(() =>
    expect(within(dialog()).getByRole("alert").textContent).toContain(
      "storage unavailable",
    ),
  );
  await user.click(button("エディターで開く"));
  expect(open).toHaveBeenCalledExactlyOnceWith("release.sh");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("削除解消では確認を取り消せて、ステージ実行中は対象を切り替えず一度だけ登録する", async () => {
  const staged = deferred<void>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(list("obsolete.txt", "keep.txt"))
    .mockResolvedValueOnce(deletion)
    .mockReturnValueOnce(staged.promise)
    .mockResolvedValueOnce(list("keep.txt"))
    .mockResolvedValueOnce(savedResolution);
  const { refresh, user } = showConflicts(invoke);
  await user.click(screen.getByRole("button", { name: "Git の競合" }));
  await user.click(await findButton("解消内容を確認"));
  expect(
    await within(dialog()).findByText(
      "obsolete.txt の削除をステージしますか？",
    ),
  ).toBeTruthy();
  expect(document.activeElement).toBe(button("キャンセル"));
  await user.click(button("キャンセル"));
  expect(stageCalls(invoke)).toEqual([]);
  await waitFor(() =>
    expect(document.activeElement).toBe(button("解消内容を確認")),
  );
  await user.click(button("解消内容を確認"));
  await user.click(await findButton("ステージして解消"));
  expect(button("ステージして解消").disabled).toBe(true);
  expect(button("競合を再取得").disabled).toBe(true);
  expect(
    within(dialog()).getByRole<HTMLSelectElement>("combobox", {
      name: "競合ファイル",
    }).disabled,
  ).toBe(true);
  fireEvent(dialog(), new Event("cancel", { cancelable: true, bubbles: true }));
  expect(dialog().isConnected).toBe(true);
  expect(stageCalls(invoke)).toEqual([
    ["stageConflict", "review", "obsolete.txt", "approved-deletion"],
  ]);
  expect(refresh).not.toHaveBeenCalled();

  await act(async () => staged.resolve());
  expect(
    await within(dialog()).findByText("obsolete.txt をステージしました。"),
  ).toBeTruthy();
  const files = await within(dialog()).findByRole<HTMLSelectElement>(
    "combobox",
    {
      name: "競合ファイル",
    },
  );
  expect(files.value).toBe("keep.txt");
  expect(within(files).getAllByRole("option")).toHaveLength(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("ステージの応答を失ったら自動再送せず、再取得した競合一覧で結果を確認できる", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(list("resolved.sh"))
    .mockResolvedValueOnce(savedResolution)
    .mockRejectedValueOnce(Error("connection lost"))
    .mockResolvedValueOnce(list());
  const { refresh, user } = showConflicts(invoke);
  await user.click(screen.getByRole("button", { name: "Git の競合" }));
  await user.click(await findButton("解消内容を確認"));
  await user.click(await findButton("ステージして解消"));
  expect((await within(dialog()).findByRole("alert")).textContent).toContain(
    "競合を再取得して、ステージと作業ファイルを確認してください。",
  );
  expect(within(dialog()).queryByText(/をステージしました/)).toBeNull();
  expect(
    within(dialog()).queryByRole("button", { name: "ステージして解消" }),
  ).toBeNull();
  expect(
    within(dialog()).queryByRole("button", { name: "解消内容を確認" }),
  ).toBeNull();
  expect(refresh).not.toHaveBeenCalled();

  await user.click(button("競合を再取得"));
  expect(
    await within(dialog()).findByText("未解消の競合はありません。"),
  ).toBeTruthy();
  expect(stageCalls(invoke)).toEqual([
    ["stageConflict", "review", "resolved.sh", "saved-version"],
  ]);
});

it("保存済みファイルに競合マーカーがある間と編集中はステージを始めない", async () => {
  const marked = {
    ...savedResolution,
    working: {
      ...savedResolution.working,
      text: "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> topic\n",
    },
    block: "markers",
    token: undefined,
  } satisfies Preview;
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(list("settings.txt"))
    .mockResolvedValueOnce(marked)
    .mockResolvedValueOnce(list("settings.txt"))
    .mockResolvedValueOnce(savedResolution);
  const canStage = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const { user } = showConflicts(invoke, "settings.txt", canStage);
  await user.click(screen.getByRole("button", { name: "Git の競合" }));
  expect(
    await within(dialog()).findByText(
      "競合マーカーが残っています。エディターで内容を編集して保存してください。",
    ),
  ).toBeTruthy();
  expect(button("解消内容を確認").disabled).toBe(true);
  await user.click(button("競合を再取得"));
  expect(
    await within(dialog()).findByText(
      "エディターで解消内容を保存してください。",
    ),
  ).toBeTruthy();
  expect(within(dialog()).queryByText(/競合マーカーが残っています/)).toBeNull();
  expect(button("解消内容を確認").disabled).toBe(true);
  expect(stageCalls(invoke)).toEqual([]);
});
