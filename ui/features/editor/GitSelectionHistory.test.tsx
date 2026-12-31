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
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { GitSelectionHistory } from "./GitSelectionHistory.tsx";

vi.mock("monaco-editor/nls/lang/ja.js", () => ({}));
vi.mock("./monaco.ts", () => ({ language: () => "plaintext" }));
vi.mock("./ReadOnlyDiff.tsx", () => ({ ReadOnlyDiff: () => null }));

const path = "src/settings.ts";
const source = "export const settings = {\n  retry: 3,\n  timeout: 10,\n};\n";
const tip = "b".repeat(40);
const commit = {
  id: "a".repeat(40),
  author: "Haru",
  authorEmail: "haru@example.org",
  date: "2026-12-01T10:15:00Z",
  subject: "タイムアウトを変更する",
  patch:
    "diff --git a/src/settings.ts b/src/settings.ts\n" +
    "--- a/src/settings.ts\n+++ b/src/settings.ts\n" +
    "@@ -3,1 +3,1 @@\n-  timeout: 5,\n+  timeout: 10,\n",
};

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
  localStorage.removeItem("grove.locale");
});

function openHistory(close = vi.fn()) {
  return render(
    <GitSelectionHistory
      session="edit"
      path={path}
      source={source}
      start={2}
      end={3}
      close={close}
    />,
  );
}

it("選択時のエディター本文と行範囲で Git 履歴を読み込み、変更を展開できる", async () => {
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitSelectionHistory")
      return {
        kind: "history",
        tip,
        shallow: false,
        limited: false,
        commits: [commit],
      };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  openHistory();
  const view = within(
    screen.getByRole("dialog", { name: "選択範囲の Git 履歴" }),
  );
  expect(invoke).toHaveBeenCalledWith(
    "gitSelectionHistory",
    "edit",
    path,
    { tip: null, source, start: 2, end: 3 },
    expect.any(String),
  );
  const summary = await view.findByText(commit.subject);
  expect(view.getByText(path)).toBeDefined();
  expect(view.getByText("2–3 行")).toBeDefined();
  expect(view.getByText(tip)).toBeDefined();
  await user.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  expect(await view.findByText("+ timeout: 10,")).toBeDefined();
  expect(view.getByText("- timeout: 5,")).toBeDefined();
});

it("コミット全体を開いて戻ると選択範囲の差分とフォーカスを復元する", async () => {
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitSelectionHistory")
      return {
        kind: "history",
        tip,
        shallow: false,
        limited: false,
        commits: [commit],
      };
    if (method === "gitCommitHistoryChanges")
      return {
        kind: "comparison",
        root: true,
        parentCount: 0,
        before: "c".repeat(40),
        after: commit.id,
        files: [],
      };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  openHistory();
  const view = within(
    screen.getByRole("dialog", { name: "選択範囲の Git 履歴" }),
  );
  await user.click(await view.findByText(commit.subject));
  await user.click(
    await view.findByRole("button", { name: "コミット全体を開く" }),
  );
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryChanges",
    "edit",
    commit.id,
    expect.any(String),
  );
  expect(await view.findByText("比較元は空のツリー")).toBeDefined();
  expect(document.activeElement).toBe(
    view.getByRole("heading", { name: commit.subject }),
  );
  await user.click(view.getByRole("button", { name: "履歴に戻る" }));
  expect(view.getByText(commit.subject).closest("details")?.open).toBe(true);
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "コミット全体を開く" }),
  );
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitSelectionHistory"),
  ).toHaveLength(1);
});

it("編集前と異なる本文は起点を固定した HEAD の行を選び直してから調べる", async () => {
  const head = "// stored settings\n" + source;
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitSelectionHistory")
      return args[2] &&
        typeof args[2] === "object" &&
        "tip" in args[2] &&
        args[2].tip
        ? {
            kind: "history",
            tip,
            shallow: false,
            limited: false,
            commits: [commit],
          }
        : { kind: "choose", tip, head };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  openHistory();
  const view = within(
    screen.getByRole("dialog", { name: "選択範囲の Git 履歴" }),
  );
  const preview = await view.findByRole("textbox", { name: "HEAD の本文" });
  expect(preview).toHaveProperty("value", head);
  expect(view.getByText(tip)).toBeDefined();
  expect(view.queryByText(commit.subject)).toBeNull();
  await user.click(view.getByRole("button", { name: "選んだ行の履歴を表示" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitSelectionHistory",
    "edit",
    path,
    { tip, source: head, start: 3, end: 4 },
    expect.any(String),
  );
  expect(await view.findByText(commit.subject)).toBeDefined();
  expect(view.getByText("3–4 行")).toBeDefined();
  await user.click(view.getByRole("button", { name: "HEAD の行を選び直す" }));
  expect(
    await view.findByRole("textbox", { name: "HEAD の本文" }),
  ).toHaveProperty("value", head);
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitSelectionHistory"),
  ).toHaveLength(2);
});

it("浅いクローンと表示上限を示し、パッチがないコミットから全体の差分を開ける", async () => {
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitSelectionHistory")
      return {
        kind: "history",
        tip,
        shallow: true,
        limited: true,
        commits: [{ ...commit, subject: "変更をマージする", patch: "" }],
      };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  openHistory();
  const view = within(
    screen.getByRole("dialog", { name: "選択範囲の Git 履歴" }),
  );
  expect(
    await view.findByText(
      /浅い履歴の境界では元の行も追加として表示されることがあります/,
    ),
  ).toBeDefined();
  expect(
    view.getByText(/表示上限に達したため、履歴の一部を省略/),
  ).toBeDefined();
  await user.click(view.getByText("変更をマージする"));
  expect(
    await view.findByText(/このコミットには選択範囲の差分がありません/),
  ).toBeDefined();
  expect(
    view.getByRole("button", { name: "コミット全体を開く" }),
  ).toBeDefined();
});

it.each([
  ["empty", /空のファイル/],
  ["timeout", /制限時間/],
  ["missing", /履歴の起点にこのファイルがありません/],
  ["unsupported", /このファイルは行範囲の履歴に対応していません/],
  ["range", /HEAD にある行を選んでください/],
] as const)("行を照会できない理由を表示する（%s）", async (kind, message) => {
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitSelectionHistory") return { kind };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  openHistory();
  const failure = await screen.findByRole("alert");
  expect(failure.textContent).toMatch(message);
  expect(screen.queryByText("履歴を読み込み中…")).toBeNull();
});

it("履歴の読み込みに失敗したら同じ選択範囲で再試行できる", async () => {
  const invoke = vi
    .fn(async (method: string, ..._args: unknown[]) => {
      if (method === "gitSelectionHistory")
        return {
          kind: "history",
          tip,
          shallow: false,
          limited: false,
          commits: [commit],
        };
      if (method === "gitCommitHistoryCancel") return;
      throw Error(method);
    })
    .mockRejectedValueOnce(Error("local Git object unavailable"));
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  openHistory();
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /履歴を取得できませんでした/,
  );
  await user.click(screen.getByRole("button", { name: "再試行" }));
  expect(await screen.findByText(commit.subject)).toBeDefined();
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitSelectionHistory"),
  ).toEqual([
    [
      "gitSelectionHistory",
      "edit",
      path,
      { tip: null, source, start: 2, end: 3 },
      expect.any(String),
    ],
    [
      "gitSelectionHistory",
      "edit",
      path,
      { tip: null, source, start: 2, end: 3 },
      expect.any(String),
    ],
  ]);
});

it("上限の手前に完全なコミットがなくても履歴がないと断定しない", async () => {
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitSelectionHistory")
      return {
        kind: "history",
        tip,
        shallow: false,
        limited: true,
        commits: [],
      };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  openHistory();
  expect(
    await screen.findByText("取得した範囲に表示できるコミットはありません。"),
  ).toBeDefined();
});

it("英語の履歴を閉じると照会を中止し、開き直しても古い応答を表示しない", async () => {
  localStorage.setItem("grove.locale", "en");
  vi.resetModules();
  const { GitSelectionHistory: EnglishHistory } =
    await import("./GitSelectionHistory.tsx");
  const history = {
    kind: "history",
    tip,
    shallow: false,
    limited: false,
    commits: [commit],
  };
  const first = deferred<typeof history>();
  const invoke = vi
    .fn(async (method: string, ..._args: unknown[]) => {
      if (method === "gitSelectionHistory") return history;
      if (method === "gitCommitHistoryCancel") return;
      throw Error(method);
    })
    .mockReturnValueOnce(first.promise);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();

  function Editor() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Git history for selection
        </button>
        {open && (
          <EnglishHistory
            session="edit"
            path={path}
            source={source}
            start={2}
            end={3}
            close={() => setOpen(false)}
          />
        )}
      </>
    );
  }

  render(<Editor />);
  const launch = screen.getByRole("button", {
    name: "Git history for selection",
  });
  await user.click(launch);
  const firstDialog = screen.getByRole("dialog", {
    name: "Git history for selection",
  });
  expect(within(firstDialog).getByText("Loading history…")).toBeDefined();
  const request = invoke.mock.calls.find(
    ([method]) => method === "gitSelectionHistory",
  );
  expect(request?.[4]).toEqual(expect.any(String));
  fireEvent(firstDialog, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(launch);
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryCancel",
    "edit",
    request?.[4],
  );

  await user.click(launch);
  const view = within(
    screen.getByRole("dialog", { name: "Git history for selection" }),
  );
  expect(await view.findByText(commit.subject)).toBeDefined();
  expect(view.getByText("Lines 2–3")).toBeDefined();
  await act(() =>
    first.resolve({
      ...history,
      commits: [{ ...commit, subject: "Late response" }],
    }),
  );
  expect(view.queryByText("Late response")).toBeNull();
});

it("大きな差分は分けて表示し、次のページでもハンク内の変更を失わない", async () => {
  const patch =
    "@@ -1 +1,800 @@\n-" + "old\n" + "+insert\n".repeat(800) + "+last\n";
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({
      kind: "history",
      tip,
      shallow: false,
      limited: false,
      commits: [{ ...commit, patch, subject: "", date: "invalid" }],
    }),
  });
  const user = userEvent.setup();
  const view = openHistory();
  await user.click(await view.findByText("件名なし"));
  const changes = await view.findByRole("region", { name: "選択範囲の差分" });
  expect(within(changes).getByText("-old")).toBeTruthy();
  expect(within(changes).queryByText("+last")).toBeNull();
  const next = view.getByRole("button", { name: "差分の次のページ" });
  await user.click(next);
  expect(within(changes).getByText("+last")).toBeTruthy();
  await user.click(view.getByRole("button", { name: "差分の前のページ" }));
  expect(within(changes).getByText("-old")).toBeTruthy();
});

it("古い差分だけを表示できない場合もコミット全体への入口を残す", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async () => ({
      kind: "history",
      tip,
      limited: false,
      shallow: false,
      commits: [{ ...commit, patch: null }],
    })),
  });
  const user = userEvent.setup();
  openHistory();
  await user.click(await screen.findByText(commit.subject));
  expect(await screen.findByText(/UTF-8/)).toBeDefined();
  expect(
    screen.getByRole("button", { name: "コミット全体を開く" }),
  ).toBeDefined();
});

it("選択を変えた後は切り替え前の応答が遅れても現在の履歴を残す", async () => {
  const current = {
    kind: "history",
    tip,
    shallow: false,
    limited: false,
    commits: [commit],
  };
  const old = deferred<typeof current>();
  vi.stubGlobal("grove", {
    invoke: vi
      .fn(async (method: string) =>
        method === "gitSelectionHistory" ? current : undefined,
      )
      .mockReturnValueOnce(old.promise),
  });
  const view = openHistory();
  view.rerender(
    <GitSelectionHistory
      session="edit"
      path={path}
      source={source}
      start={3}
      end={3}
      close={vi.fn()}
    />,
  );
  await screen.findByText(commit.subject);
  await act(() =>
    old.resolve({ ...current, commits: [{ ...commit, subject: "古い応答" }] }),
  );
  expect(screen.getByText(commit.subject)).toBeDefined();
});
