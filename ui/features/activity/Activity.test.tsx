// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import { useSubmission } from "./useSubmission.ts";
import * as promptRecovery from "./promptRecovery.ts";
import { userEvent } from "@testing-library/user-event";
import { StrictMode } from "react";
import {
  act,
  cleanup,
  renderHook,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";

import { Activity } from "./Activity.tsx";
import { deferred } from "../../../test/deferred.ts";
import { useWorkspaceKeys } from "../workspace/useWorkspaceKeys.ts";
import { shortcuts } from "../settings/keyboard.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

it("設定したショートカットだけで依頼を送り、別の操作に割り当てたCtrl+Enterはワークスペースに渡す", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  HTMLElement.prototype.scrollTo = vi.fn();
  const action = vi.fn();
  const bindings = {
    ...shortcuts,
    "Focus prompt": "Ctrl+Shift+Enter",
    Commands: "Ctrl+Enter",
  };
  renderHook(() =>
    useWorkspaceKeys({
      action,
      bindings,
      modal: "",
      cycleSession: vi.fn(),
      dismiss: vi.fn(),
    }),
  );
  render(
    <Activity
      promptShortcut={bindings["Focus prompt"]}
      session={{
        id: "test",
        repo: "repo",
        name: "test",
        cwd: "cwd",
        base: "base",
        archived: 0,
        state: "ready",
      }}
      detail={{ events: [], asks: [], notes: [], points: [] }}
      rev="revision"
      page={vi.fn()}
      open={vi.fn()}
    />,
  );
  const field = screen.getByTestId("prompt");
  fireEvent.change(field, { target: { value: "修正して" } });
  const submitKeys = { key: "Enter", shiftKey: true, ctrlKey: true };
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  expect(action).toHaveBeenCalledExactlyOnceWith("Commands");
  fireEvent.keyDown(field, { ...submitKeys, isComposing: true });
  fireEvent.keyDown(field, { ...submitKeys, keyCode: 229 });
  fireEvent.keyDown(field, { ...submitKeys, repeat: true });
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.getByTestId("send").title).toContain("Ctrl+Shift+Enter");
  await act(async () => {
    fireEvent.keyDown(field, submitKeys);
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("run", "test", "修正して");
  expect(action).toHaveBeenCalledTimes(1);
});

it("旧版の依頼下書きを維持し、入力と送信後の消去をどちらも直ちに保存する", async () => {
  const draftKey = "drafthistory";
  localStorage.setItem(draftKey, JSON.stringify("以前の依頼"));
  const flushDraftStorage = vi.fn(async () => {});
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke, flushDraftStorage });
  render(<Activity {...historyFixture()} />);
  const prompt = screen.getByTestId("prompt") as HTMLTextAreaElement;
  expect(prompt.value).toBe("以前の依頼");
  expect(flushDraftStorage).not.toHaveBeenCalled();
  fireEvent.change(prompt, { target: { value: "改訂した依頼" } });
  expect(localStorage.getItem(draftKey)).toBe(JSON.stringify("改訂した依頼"));
  expect(flushDraftStorage).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.click(screen.getByTestId("send"));
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "run",
    "history",
    "改訂した依頼",
  );
  expect(localStorage.getItem(draftKey)).toBe(JSON.stringify(""));
  expect(flushDraftStorage).toHaveBeenCalledTimes(2);
});

const earlier = /以前の履歴|Earlier activity/;
const latest = /最新の履歴|Latest activity/;

function historyFixture() {
  HTMLElement.prototype.scrollTo = vi.fn();
  return {
    session: {
      id: "history",
      repo: "repo",
      name: "test",
      cwd: "cwd",
      base: "base",
      archived: 0,
      state: "ready",
    } as const,
    detail: {
      events: [],
      asks: [],
      notes: [
        {
          sid: "history",
          id: "draft",
          delivery: "draft",
          sent: 0,
          retryToken: "",
          path: "main.ts",
          oldPath: "main.ts",
          side: "new",
          start: 1,
          end: 1,
          base: "base",
          target: "revision",
          code: "",
          text: "pending review",
        } as const,
      ],
      points: [],
    },
    rev: "revision",
    page: vi.fn(),
    open: vi.fn(),
  };
}

it("履歴のカーソルが0でも最新の活動に戻れるようにし、現在の下書きや数字の0は表示しない", () => {
  const props = historyFixture();
  const view = render(<Activity {...props} until={0} />);
  const log = screen.getByRole("log");
  expect(log.textContent).not.toMatch(/0/);
  expect(screen.queryByTestId("note")).toBeNull();
  expect(
    screen.getByText(/これより前の履歴はありません|No earlier activity/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: latest }));
  expect(props.page).toHaveBeenCalledExactlyOnceWith();
  view.rerender(<Activity {...props} />);
  expect(screen.queryByRole("button", { name: latest })).toBeNull();
  expect(screen.getByText("pending review")).toBeTruthy();
});

it("ページが満杯でも通番1で遡るのを止め、別セッションによる欠番があっても最新の活動に戻れる", () => {
  const props = historyFixture();
  const fullPage = (start: number) => ({
    ...props.detail,
    events: Array.from({ length: 150 }, (_, index) => ({
      seq: start + index,
      sid: "history",
      kind: "delta",
      text: "a",
      time: 1,
    })),
  });
  const view = render(<Activity {...props} detail={fullPage(1)} />);
  expect(screen.queryByRole("button", { name: earlier })).toBeNull();
  view.rerender(<Activity {...props} detail={fullPage(9)} />);
  fireEvent.click(screen.getByRole("button", { name: earlier }));
  expect(props.page).toHaveBeenCalledExactlyOnceWith(8);
  view.rerender(<Activity {...props} until={8} />);
  expect(
    screen.getByText(/これより前の履歴はありません|No earlier activity/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: latest }));
  expect(props.page).toHaveBeenLastCalledWith();
});

const submissionTypes = [
  { name: "実装依頼", button: "send" },
  { name: "レビュー", button: "submit-review" },
];

function beginSubmission(button: string) {
  if (button === "send") {
    fireEvent.change(screen.getByTestId("prompt"), {
      target: { value: "テストを追加" },
    });
  }
  fireEvent.click(screen.getByTestId(button));
}

it.for(submissionTypes)(
  "$name の送信中に別のセッションへ移動しても、その履歴を最新に戻さない",
  async ({ button }) => {
    const reply = deferred<void>();
    const invoke = vi.fn(() => reply.promise);
    vi.stubGlobal("grove", { invoke });
    const props = historyFixture();
    const view = render(<Activity key="history" {...props} />);
    beginSubmission(button);
    expect(invoke).toHaveBeenCalledOnce();
    view.rerender(
      <Activity
        key="next"
        {...props}
        session={{ ...props.session, id: "next" }}
        until={42}
      />,
    );
    const nextDraft = "別の作業";
    fireEvent.change(screen.getByTestId("prompt"), {
      target: { value: nextDraft },
    });
    await act(async () => reply.resolve());
    expect(props.page).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: latest })).toBeTruthy();
    expect(localStorage.getItem("draftnext")).toBe(JSON.stringify(nextDraft));
  },
);

it.for(submissionTypes)(
  "$name の回答を待つ間に同じセッションの別の履歴を開いたら閲覧位置と新しい下書きを維持する",
  async ({ button }) => {
    const reply = deferred<void>();
    const invoke = vi.fn(() => reply.promise);
    vi.stubGlobal("grove", { invoke });
    const props = historyFixture();
    const view = render(<Activity {...props} />);
    beginSubmission(button);
    expect(invoke).toHaveBeenCalledOnce();
    view.rerender(<Activity {...props} until={0} />);
    fireEvent.change(screen.getByTestId("prompt"), {
      target: { value: "次の依頼" },
    });
    await act(async () => reply.resolve());
    expect(props.page).not.toHaveBeenCalled();
    expect(localStorage.getItem("drafthistory")).toBe(
      JSON.stringify("次の依頼"),
    );
  },
);

it("送信中に選んだツールタブを維持し、送信が成功した依頼文だけを消す", async () => {
  const reply = deferred<void>();
  vi.stubGlobal("grove", { invoke: () => reply.promise });
  const props = historyFixture();
  render(<Activity {...props} />);
  beginSubmission("send");
  const toolsTab = screen.getByRole("button", { name: /ツール|Tools/ });
  fireEvent.click(toolsTab);
  await act(async () => reply.resolve());
  expect(toolsTab.getAttribute("aria-pressed")).toBe("true");
  expect(props.page).not.toHaveBeenCalled();
  expect(localStorage.getItem("drafthistory")).toBe(JSON.stringify(""));
});

it.for(submissionTypes)(
  "過去の履歴から $name を送信し、閲覧位置が変わっていない場合は最新へ戻る",
  async ({ button }) => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("grove", { invoke });
    const props = historyFixture();
    render(<Activity {...props} until={10} />);
    await act(async () => beginSubmission(button));
    expect(invoke).toHaveBeenCalledOnce();
    expect(props.page).toHaveBeenCalledExactlyOnceWith();
  },
);

it("依頼の送信中に履歴を往復したら、同じ通番に戻っても送信前の画面からは移動させない", async () => {
  const reply = deferred<void>();
  vi.stubGlobal("grove", { invoke: () => reply.promise });
  const props = historyFixture();
  const view = render(<Activity {...props} until={10} />);
  beginSubmission("send");
  view.rerender(<Activity {...props} until={3} />);
  view.rerender(<Activity {...props} until={10} />);
  await act(async () => reply.resolve());
  expect(props.page).not.toHaveBeenCalled();
  expect(localStorage.getItem("drafthistory")).toBe(JSON.stringify(""));
});

function sessionView(id: string) {
  const props = historyFixture();
  return (
    <StrictMode>
      <Activity key={id} {...props} session={{ ...props.session, id }} />
    </StrictMode>
  );
}
function promptField() {
  return screen.getByTestId("prompt") as HTMLTextAreaElement;
}
it("別セッションの表示中に送信が成功した依頼文は戻っても復元しない", async () => {
  const reply = deferred<void>();
  vi.stubGlobal("grove", { invoke: () => reply.promise });
  const view = render(sessionView("east"));
  beginSubmission("send");
  view.rerender(sessionView("west"));
  await act(async () => reply.resolve());
  view.rerender(sessionView("east"));
  expect(promptField().value).toBe("");
  expect(localStorage.getItem("drafteast")).toBe(JSON.stringify(""));
});

it.for(submissionTypes)(
  "$name の送信中に他のセッションを往復しても重複送信を防ぎ、受理後に送信制限を解除する",
  async ({ button }) => {
    const reply = deferred<void>();
    const invoke = vi.fn(() => reply.promise);
    vi.stubGlobal("grove", { invoke });
    const view = render(sessionView("east"));
    beginSubmission(button);
    view.rerender(sessionView("west"));
    expect(screen.getByTestId("submit-review").hasAttribute("disabled")).toBe(
      false,
    );
    view.rerender(sessionView("east"));
    const locked = screen.getByTestId(button).hasAttribute("disabled");
    fireEvent.click(screen.getByTestId(button));
    await act(async () => reply.resolve());
    expect(locked).toBe(true);
    expect(invoke).toHaveBeenCalledOnce();
    expect(screen.getByTestId("submit-review").hasAttribute("disabled")).toBe(
      false,
    );
  },
);
it("送信中に依頼文を消して同文を再入力しても別の下書きとして保持する", async () => {
  const reply = deferred<void>();
  vi.stubGlobal("grove", { invoke: () => reply.promise });
  const view = render(sessionView("east"));
  beginSubmission("send");
  fireEvent.change(promptField(), { target: { value: "" } });
  fireEvent.change(promptField(), { target: { value: "テストを追加" } });
  await act(async () => reply.resolve());
  expect(promptField().value).toBe("テストを追加");
  view.rerender(sessionView("west"));
  view.rerender(sessionView("east"));
  expect(promptField().value).toBe("テストを追加");
});
it("送信が失敗しても未送信の依頼を保持し、手動で再送できる", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("受理されませんでした"))
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  render(sessionView("east"));
  await act(async () => beginSubmission("send"));
  expect(screen.getByRole("alert").textContent).toContain(
    "受理されませんでした",
  );
  expect(promptField().value).toBe("テストを追加");
  await act(async () => fireEvent.click(screen.getByTestId("send")));
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(promptField().value).toBe("");
});

it("保存先の容量不足で永続化できなくてもセッションの往復で書きかけの依頼を失わない", () => {
  const warn = vi.fn();
  vi.stubGlobal("alert", warn);
  const view = render(sessionView("full"));
  const failedWrite = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  try {
    fireEvent.change(promptField(), { target: { value: "退避したい依頼" } });
    expect(warn).toHaveBeenCalledOnce();
    view.rerender(sessionView("west"));
    view.rerender(sessionView("full"));
    expect(promptField().value).toBe("退避したい依頼");
    fireEvent.change(promptField(), { target: { value: "保存し直す" } });
    expect(localStorage.getItem("draftfull")).toBe(
      JSON.stringify("保存し直す"),
    );
  } finally {
    failedWrite.mockRestore();
  }
});

it("送信待ちにログを上へスクロールした場合は最新の履歴に移動しない", async () => {
  const reply = deferred<void>();
  vi.stubGlobal("grove", { invoke: () => reply.promise });
  const props = historyFixture();
  render(<Activity {...props} />);
  beginSubmission("send");
  const log = screen.getByRole("log");
  Object.defineProperty(log, "scrollHeight", { value: 900 });
  fireEvent.scroll(log);
  await act(async () => reply.resolve());
  expect(props.page).not.toHaveBeenCalled();
  await act(async () => beginSubmission("send"));
  expect(props.page).toHaveBeenCalledExactlyOnceWith();
});

it("ほかのセッションへ移動中の失敗は送信元にだけ表示して下書きと再送手段を残す", async () => {
  const reply = deferred<void>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(async () => {
      await reply.promise;
      throw new Error("再接続してください");
    })
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  const view = render(sessionView("east"));
  beginSubmission("send");
  view.rerender(sessionView("west"));
  await act(async () => reply.resolve());
  expect(screen.queryByRole("alert")).toBeNull();
  view.rerender(sessionView("east"));
  expect(screen.getByRole("alert").textContent).toContain("再接続してください");
  expect(promptField().value).toBe("テストを追加");
  await act(async () => fireEvent.click(screen.getByTestId("send")));
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("末尾付近でスクロール通知より先に行が増えても追従する", () => {
  const props = historyFixture();
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement) {
    this.scrollTop = this.scrollHeight - this.clientHeight;
  });
  const { rerender } = render(<Activity {...props} />);
  const log = screen.getByRole("log");
  let height = 1200;
  Object.defineProperty(log, "scrollHeight", { get: () => height });
  Object.defineProperty(log, "clientHeight", { value: 250 });
  log.scrollTop = 950;
  fireEvent.scroll(log);
  log.scrollTop = 949;
  height += 150;
  rerender(<Activity {...props} detail={{ ...props.detail, events: [] }} />);
  expect(log.scrollTop).toBe(1100);
});

it.each(["通知前", "通知前の履歴更新後", "通知後"])(
  "スクロール%sに GitHub を開いて戻っても閲覧位置と下書きとフォーカスを保つ",
  async (timing) => {
    const invoke = vi.fn().mockResolvedValue({ repositories: [] });
    vi.stubGlobal("grove", { invoke });
    HTMLElement.prototype.scrollTo = vi.fn();
    const view = () => (
      <Activity
        session={{
          id: "git-session",
          name: "work",
          repo: "repo",
          cwd: "tree",
          base: "base",
          state: "ready",
          archived: 0,
        }}
        detail={{ events: [], asks: [], notes: [], points: [] }}
        rev="revision"
        page={vi.fn()}
        open={vi.fn()}
        onCreated={vi.fn()}
      />
    );
    const { rerender } = render(view());
    fireEvent.change(screen.getByTestId("prompt"), {
      target: { value: "書きかけ" },
    });
    const log = screen.getByRole("log");
    Object.defineProperty(log, "scrollHeight", { value: 1200 });
    Object.defineProperty(log, "clientHeight", { value: 250 });
    log.scrollTop = 950;
    fireEvent.scroll(log);
    HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement) {
      this.scrollTop = 950;
    });
    log.scrollTop = 420;
    if (timing === "通知後") fireEvent.scroll(log);
    if (timing === "通知前の履歴更新後") rerender(view());
    expect(log.scrollTop).toBe(420);
    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /閉じる|Close/ }),
    );
    expect(screen.getByRole("log").scrollTop).toBe(420);
    expect(screen.getByDisplayValue("書きかけ")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "GitHub" }),
    );
    expect(invoke.mock.calls.some(([key]) => key === "run")).toBe(false);
  },
);

it.each([null, "編集済み", ""])(
  "Issue の初期下書きは手元の入力がない場合だけ復元する（%s）",
  async (saved) => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("grove", { invoke });
    HTMLElement.prototype.scrollTo = vi.fn();
    const id = "from-issue-" + String(saved);
    if (saved !== null)
      localStorage.setItem("draft" + id, JSON.stringify(saved));
    const panel = render(
      <Activity
        session={{
          id: id,
          name: "work",
          repo: "repo",
          cwd: "tree",
          base: "base",
          state: "ready",
          archived: 0,
        }}
        detail={{ events: [], asks: [], notes: [], points: [] }}
        rev="rev"
        page={vi.fn()}
        open={vi.fn()}
      />,
    );
    panel.rerender(
      <Activity
        session={{
          id: id,
          name: "work",
          repo: "repo",
          cwd: "tree",
          base: "base",
          state: "ready",
          archived: 0,
        }}
        detail={{
          events: [],
          asks: [],
          notes: [],
          points: [],
          initialDraft: { id: id, body: "Issue #8 本文" },
        }}
        rev="rev"
        page={vi.fn()}
        open={vi.fn()}
      />,
    );
    expect(screen.getByTestId<HTMLTextAreaElement>("prompt").value).toBe(
      saved ?? "Issue #8 本文",
    );
    expect(
      invoke.mock.calls.filter(([key]) => key === "initialDraftStored"),
    ).toHaveLength(saved === null ? 0 : 1);
    expect(localStorage.getItem("draft" + id)).toBe(
      JSON.stringify(saved ?? "Issue #8 本文"),
    );
  },
);

it.each([
  ["claude", "Claude Code"],
  ["codex", "Codex"],
] as const)(
  "分岐元の応答にも引き継いだ %s の名前を表示する",
  async (provider, label) => {
    const props = historyFixture();
    const origin = {
      source: "parent",
      name: "親",
      tree: "a".repeat(40),
      until: 10,
    };
    const invoke = vi.fn().mockResolvedValue([
      {
        kind: "assistant",
        sid: origin.source,
        text: "親の応答",
        time: 1,
        seq: 10,
      },
    ]);
    vi.stubGlobal("grove", { invoke });
    render(
      <Activity
        {...props}
        session={{ ...props.session, provider }}
        detail={{ ...props.detail, notes: [], origin }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /分岐元の履歴/ }));
    const reply = await screen.findByRole("article");
    expect(within(reply).getByText("親の応答")).toBeTruthy();
    expect(within(reply).getByText(label)).toBeTruthy();
  },
);

it.each([
  "応答が先",
  "一覧の更新が先",
  "別の場所へ移動",
  "移動後にフォーカスを解除",
])(
  "引き継いだ下書きだけにフォーカスを戻し、待機中の移動を尊重する（%s）",
  async (order) => {
    const user = userEvent.setup();
    const moved = deferred<string>();
    const props = historyFixture();
    const before = { ...props.detail.notes[0], target: "old", code: "same" };
    const after = { ...before, id: "new", target: props.rev, start: 2, end: 2 };
    const other = { ...after, id: "other", path: "other.ts" };
    const invoke = vi
      .fn()
      .mockResolvedValueOnce([
        { path: before.path, oldPath: before.oldPath, status: "M" },
      ])
      .mockResolvedValueOnce({ before: "", after: "prefix\nsame" })
      .mockReturnValueOnce(moved.promise);
    vi.stubGlobal("grove", { invoke });
    const pane = render(
      <Activity
        {...props}
        detail={{ ...props.detail, notes: [before, other] }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "引き継ぎを確認" }));
    const confirm = await screen.findByRole("button", {
      name: "この位置に引き継ぐ",
    });
    confirm.focus();
    await user.keyboard("{Enter}");
    expect(invoke).toHaveBeenLastCalledWith(
      "reanchor",
      "history",
      "draft",
      "old",
      "revision",
      2,
    );
    const update = () =>
      pane.rerender(
        <Activity
          {...props}
          detail={{ ...props.detail, notes: [other, after] }}
        />,
      );
    const prompt = screen.getByTestId("prompt");
    if (order === "別の場所へ移動") prompt.focus();
    if (order === "移動後にフォーカスを解除") {
      prompt.focus();
      prompt.blur();
    }
    if (order === "一覧の更新が先") update();
    await act(async () => moved.resolve(after.id));
    if (order !== "一覧の更新が先") update();
    const link = screen.getByRole("button", { name: /main\.ts .*2 行目/ });
    const expected =
      order === "移動後にフォーカスを解除"
        ? document.body
        : order === "別の場所へ移動"
          ? prompt
          : link;
    expect(document.activeElement).toBe(expected);
  },
);

it("容量不足の間に編集した Issue の下書きを開き直したときに再保存する", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  vi.spyOn(window, "alert").mockImplementation(() => {});
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw Error("quota");
    });
  const openDraft = () =>
    renderHook(() => useSubmission("retry-issue", "初期本文"));
  try {
    const first = openDraft();
    act(() => first.result.current.setDraft("最新の編集"));
    expect(invoke).not.toHaveBeenCalled();
    first.unmount();
    storage.mockRestore();
    const second = openDraft();
    expect(second.result.current.draft).toBe("最新の編集");
    expect(localStorage.getItem("draftretry-issue")).toBe(
      JSON.stringify("最新の編集"),
    );
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it("送達不明の指摘は明示確認した時だけ再送し、同じセッションの未送信分と確認トークンを渡す", async () => {
  const props = historyFixture();
  const open = vi.fn();
  const prior = {
    ...props.detail.notes[0],
    id: "delivery-unknown",
    delivery: "uncertain" as const,
    retryToken: "retry-reviewed",
    side: "old" as const,
    start: 2,
    end: 4,
    text: "保存済みの入力を保つ",
  };
  const sent = {
    ...prior,
    id: "delivered",
    sent: 1 as const,
    delivery: "sent" as const,
    retryToken: "",
    target: "earlier",
    text: "実行済みの指摘",
  };
  const drafting = { ...props.detail.notes[0], path: "second.ts" };
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  const user = userEvent.setup();
  try {
    render(
      <Activity
        {...props}
        open={open}
        detail={{ ...props.detail, notes: [prior, sent, drafting] }}
      />,
    );
    expect(screen.getByText(/再送すると同じ作業が繰り返される/)).toBeDefined();
    expect(screen.queryByText(sent.text)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "main.ts · 変更前 2–4 行目" }),
    );
    expect(open).toHaveBeenCalledExactlyOnceWith(prior);
    await user.click(screen.getByRole("button", { name: "レビュー 3" }));
    expect(screen.getByText(sent.text)).toBeDefined();
    expect(screen.getByText(/送信済み.*旧版/)).toBeDefined();
    const send = screen.getByRole("button", { name: "再送を確認 · 2" });
    await user.click(send);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("履歴と差分を確認"),
    );
    expect(invoke).not.toHaveBeenCalled();
    await user.click(send);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      "run",
      "history",
      "",
      [prior.id, drafting.id],
      undefined,
      ["retry-reviewed"],
    );
    expect(props.page).toHaveBeenCalledOnce();
  } finally {
    confirm.mockRestore();
  }
});

it("依頼中は送信を増やさず、現在の実行を中断できる", async () => {
  const props = historyFixture();
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  render(
    <Activity
      {...props}
      session={{ ...props.session, thread: "current-thread", state: "running" }}
    />,
  );
  expect(screen.getByText("会話を再開")).toBeDefined();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "中断" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("interrupt", "history");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: /修正を依頼/ })
      .disabled,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "破棄" }).disabled,
  ).toBe(true);
});

it("未送信の指摘を破棄する操作は選んだ指摘の ID だけを渡す", async () => {
  const props = historyFixture();
  const pending = {
    ...props.detail.notes[0],
    delivery: "sending" as const,
    id: "still-sending",
    text: "送信の確認中",
  };
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  render(
    <Activity
      {...props}
      detail={{ ...props.detail, notes: [pending, ...props.detail.notes] }}
    />,
  );
  const [sending, draft] = screen.getAllByRole<HTMLButtonElement>("button", {
    name: "破棄",
  });
  expect(sending.disabled).toBe(true);
  expect(draft.disabled).toBe(false);
  await userEvent.setup().click(draft);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("discard", "history", "draft");
});

it("履歴から再実行する場合は現在の作業先を確認し、開始後に活動欄へフォーカスを戻す", async () => {
  const props = historyFixture();
  const taskKey = "a".repeat(64);
  const priorRevision = "b".repeat(40);
  const worktreeRevision = "c".repeat(40);
  const event = {
    seq: 29,
    sid: "history",
    time: 1,
    text: "",
    kind: "jobResult",
    jobResult: {
      command: "make test",
      state: "failed" as const,
      revision: priorRevision,
      taskKey,
      locations: [],
    },
  };
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({
      tree: worktreeRevision,
      cwd: "/worktrees/orders",
      job: { key: taskKey, command: "make test" },
    })
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  const dialogMethods = Object.getOwnPropertyDescriptors(
    HTMLDialogElement.prototype,
  );
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  try {
    render(
      <Activity
        {...props}
        until={30}
        detail={{ ...props.detail, events: [event] }}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "再実行を確認" }));
    const modal = within(
      await screen.findByRole("dialog", { name: "現在の作業ツリーで再実行" }),
    );
    expect(modal.getByText("/worktrees/orders")).toBeDefined();
    expect(modal.getByText("make test")).toBeDefined();
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      "previewTaskRerun",
      "history",
      29,
    );
    expect(props.page).not.toHaveBeenCalled();
    await user.click(modal.getByRole("button", { name: "再実行する" }));
    expect(invoke).toHaveBeenLastCalledWith(
      "rerunTask",
      "history",
      29,
      taskKey,
      worktreeRevision,
    );
    expect(props.page).toHaveBeenCalledExactlyOnceWith();
    expect(document.activeElement).toBe(screen.getByRole("log"));
    expect(
      screen.queryByRole("dialog", { name: "現在の作業ツリーで再実行" }),
    ).toBeNull();
  } finally {
    cleanup();
    for (const key of ["showModal", "close"] as const) {
      const descriptor = dialogMethods[key];
      if (descriptor)
        Object.defineProperty(HTMLDialogElement.prototype, key, descriptor);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, key);
    }
  }
});

it("旧版で空にした依頼欄と新版の下書きを表示し、空欄を選んでも送信しない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  HTMLElement.prototype.scrollTo = vi.fn();
  localStorage.setItem("drafthistory", JSON.stringify(""));
  const recover = vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "新版の下書き",
    revision: 3,
    legacyHash: createHash("sha256")
      .update(JSON.stringify("移行時の下書き"))
      .digest("hex"),
  });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  try {
    render(<Activity {...historyFixture()} />);
    const older = await screen.findByRole("button", {
      name: "旧版で保存した本文",
    });
    expect(screen.getByTestId<HTMLTextAreaElement>("prompt").value).toBe(
      "新版の下書き",
    );
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "旧版で保存した本文",
      }).value,
    ).toBe("");
    expect(screen.getByTestId<HTMLButtonElement>("send").disabled).toBe(true);
    await act(async () => fireEvent.click(older));
    expect(screen.getByTestId<HTMLTextAreaElement>("prompt").value).toBe("");
    expect(screen.getByTestId<HTMLButtonElement>("send").disabled).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("prompt"));
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    recover.mockRestore();
    save.mockRestore();
  }
});

it("復旧先の読込失敗から再試行し、確定した依頼だけを送れる状態に戻す", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  HTMLElement.prototype.scrollTo = vi.fn();
  localStorage.setItem(
    "grove.prompt.copy.drafthistory",
    JSON.stringify({
      text: "コピーできる控え",
      revision: 1,
      legacyHash: null,
    }),
  );
  const recover = vi
    .spyOn(promptRecovery, "recoverPrompt")
    .mockRejectedValueOnce(new Error("一時的に読めない"))
    .mockResolvedValueOnce({
      text: "復旧した依頼",
      revision: 2,
      legacyHash: null,
    });
  try {
    render(<Activity {...historyFixture()} />);
    const retry = await screen.findByRole("button", {
      name: "読み込みを再試行",
    });
    expect(screen.getByTestId<HTMLTextAreaElement>("prompt").readOnly).toBe(
      true,
    );
    expect(screen.getByTestId<HTMLTextAreaElement>("prompt").value).toBe(
      "コピーできる控え",
    );
    expect(screen.getByTestId<HTMLButtonElement>("send").disabled).toBe(true);
    await act(async () => fireEvent.click(retry));
    expect(screen.getByTestId<HTMLTextAreaElement>("prompt").value).toBe(
      "復旧した依頼",
    );
    expect(screen.getByTestId<HTMLButtonElement>("send").disabled).toBe(false);
    expect(document.activeElement).toBe(screen.getByTestId("prompt"));
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    recover.mockRestore();
  }
});
