// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MessageChannel, MessagePort } from "node:worker_threads";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../src/store.ts";
import type { Note } from "../src/modules/review/comment.ts";
import { deferred } from "../test/deferred.ts";
import type { Installed } from "./features/plugins/installation.ts";
import type { Meta } from "./shared/bridge.ts";

vi.mock("react-dom/client", { spy: true });
// These entry point tests reopen the renderer in one jsdom window.
// Monaco's global command registry persists across those resets.
vi.mock("./features/workspace/Code.tsx", () => ({ Code: () => null }));
vi.mock("./features/search/search.worker.ts?worker", async () => {
  const { createSearchIndex } =
    await import("./features/search/searchIndex.ts");
  type Search = ReturnType<typeof createSearchIndex>;
  return {
    default: class SearchWorker {
      search = createSearchIndex();
      onmessage?: (event: { data: ReturnType<Search> }) => void;
      postMessage(request: Parameters<Search>[0]) {
        queueMicrotask(() => this.onmessage?.({ data: this.search(request) }));
      }
      terminate() {
        this.onmessage = undefined;
      }
    },
  };
});

beforeAll(async () => {
  await import("./main.tsx");
});

beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = '<div id="root"></div>';
  localStorage.clear();
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  Object.assign(HTMLElement.prototype, {
    scrollIntoView() {},
    scrollTo(this: HTMLElement, _left: number, top: number) {
      this.scrollTop = top;
    },
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(async () => {
  const { createRoot } = await import("react-dom/client");
  for (const result of vi.mocked(createRoot).mock.results) {
    if (result.type === "return") act(() => result.value.unmount());
  }
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function start(
  invoke: Window["grove"]["invoke"],
  events: Partial<
    Pick<Window["grove"], "on" | "reloadRenderer" | "onDesktopOpen">
  > = {},
) {
  window.grove = { invoke, on: () => () => {}, ...events };
  const user = userEvent.setup();
  await act(async () => {
    await import("./main.tsx");
  });
  return user;
}

it("起動後、復旧に失敗した作業先の記録を確認し、選んだ記録だけを一覧から外す", async () => {
  const entries = [
    { id: "a", name: "編集中", cwd: "/trees/a" },
    { id: "b", name: "公開準備", cwd: "/trees/b" },
  ];
  const reply = deferred<void>();
  const writes: unknown[] = [];
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  const user = await start(async (method, id) => {
    switch (method) {
      case "list":
        return [];
      case "pendingSessions":
        return [...entries];
      case "recoverSession":
        writes.push([method, id]);
        await reply.promise;
        throw Error("作業先を確認できません");
      case "forgetPendingSession":
        writes.push([method, id]);
        return entries.splice(
          entries.findIndex((entry) => entry.id === id),
          1,
        );
      default:
        throw Error(method);
    }
  });
  await user.click(await screen.findByRole("button", { name: "復旧 (2)" }));
  const recovery = within(
    screen.getByRole("region", { name: "作成が中断されたセッション" }),
  );
  expect(recovery.getByText("/trees/b")).toBeTruthy();
  await user.click(
    recovery.getAllByRole("button", { name: "作業ツリーから復旧" })[1],
  );
  const forget = recovery.getAllByRole("button", { name: "記録のみ削除" });
  await user.click(forget[0]);
  expect(confirm).not.toHaveBeenCalled();
  reply.resolve();
  expect((await recovery.findByRole("alert")).textContent).toContain(
    "作業先を確認できません",
  );
  await user.click(forget[1]);
  expect(confirm).toHaveBeenCalledWith(
    expect.stringContaining("作業ツリーとブランチは残ります"),
  );
  expect(writes).toEqual([["recoverSession", "b"]]);
  await user.click(forget[1]);
  expect(writes).toEqual([
    ["recoverSession", "b"],
    ["forgetPendingSession", "b"],
  ]);
  await screen.findByRole("button", { name: "復旧 (1)" });
  expect(recovery.queryByText("公開準備")).toBeNull();
  expect(recovery.getByText("編集中")).toBeTruthy();
});

const repository = "/projects/invoices";
const base = "a".repeat(40);
const head = "b".repeat(40);
const worktree = {
  id: "invoice",
  repo: repository,
  cwd: "/trees/invoices",
  base,
  name: "請求書の確認",
  archived: 0,
  state: "ready",
} satisfies Session;
const detachedHead: Meta = {
  rev: head,
  branch: "(detached)",
  head,
  files: [],
  branches: [],
  trees: [],
  stagedChangesDiffer: false,
};

function sessionService(
  initialSessions: Session[],
  extra: Window["grove"]["invoke"] = async (method) => {
    throw Error(method);
  },
  inspection = detachedHead,
) {
  const sessions = initialSessions.map((session) => ({ ...session }));
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method, ...args) => {
    switch (method) {
      case "list":
        return sessions.map((session) => ({ ...session }));
      case "pendingSessions":
        return [];
      case "detail":
        return { events: [], notes: [], points: [], asks: [] };
      case "inspect":
        return inspection;
      case "changes":
        return [];
      case "javaRunState":
      case "nodeRunState":
        return undefined;
      case "create": {
        if (
          typeof args[1] !== "string" ||
          (args[2] !== "claude" && args[2] !== "codex")
        )
          throw Error(method);
        const created: Session = {
          ...worktree,
          name: args[1],
          provider: args[2],
        };
        sessions.push(created);
        return created;
      }
      case "rename": {
        const session = sessions.find((row) => row.id === args[0]);
        if (!session || typeof args[1] !== "string") throw Error(method);
        session.name = args[1];
        return;
      }
      default:
        return extra(method, ...args);
    }
  });
  return invoke;
}

it("選んだ Git リポジトリに Claude Code のセッションを作り、作業先と現在の版を確認する", async () => {
  const invoke = sessionService([], async (method) => {
    if (method === "choose") return repository;
    throw Error(method);
  });
  const user = await start(invoke);
  const dialog = within(
    await screen.findByRole("dialog", { name: "新規セッション" }),
  );
  await user.click(dialog.getByRole("button", { name: "参照" }));
  await waitFor(() =>
    expect(dialog.getByLabelText("Git リポジトリ")).toHaveProperty(
      "value",
      repository,
    ),
  );
  await user.selectOptions(dialog.getByLabelText("エージェント"), "claude");
  expect(dialog.getByText(/Claude Code のログインを使います/)).toBeTruthy();
  await user.type(dialog.getByLabelText("セッション名"), worktree.name);
  await user.click(dialog.getByRole("button", { name: "セッションを作成" }));

  expect(invoke.mock.calls.filter(([method]) => method === "choose")).toEqual([
    ["choose"],
  ]);
  expect(invoke.mock.calls.filter(([method]) => method === "create")).toEqual([
    ["create", repository, worktree.name, "claude"],
  ]);
  const session = await screen.findByRole("button", { current: true });
  expect(session.textContent).toContain(worktree.name);
  expect(session.textContent).toContain("Claude Code");
  expect(screen.queryByRole("dialog")).toBeNull();
  const footer = within(screen.getByRole("contentinfo"));
  expect(await footer.findByText(worktree.cwd)).toBeTruthy();
  expect(await footer.findByText(/ブランチ未選択.*bbbbbbbb/)).toBeTruthy();
  for (const name of [`新規セッション · ${repository}`, "新規セッション"]) {
    await user.click(screen.getByRole("button", { name }));
    const next = within(
      await screen.findByRole("dialog", { name: "新規セッション" }),
    );
    expect(next.getByLabelText("Git リポジトリ")).toHaveProperty(
      "value",
      repository,
    );
    await user.click(next.getByRole("button", { name: "キャンセル" }));
  }
});

async function selectCommand(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) {
  await user.click(screen.getByRole("button", { name: "コマンドパレット" }));
  const field = await screen.findByRole("combobox", {
    name: "コマンドパレット",
  });
  expect(document.activeElement).toBe(field);
  await user.paste(label);
  await user.keyboard("{Enter}");
}

it.each([
  {
    locale: "ja",
    newSession: "新規セッション",
    palette: "コマンドパレット",
    comparison: "テキストを比較",
  },
  {
    locale: "en",
    newSession: "New session",
    palette: "Command palette",
    comparison: "Compare texts",
  },
])(
  "セッションなしでコマンドパレットからテキスト比較を開ける ($locale)",
  async ({ locale, newSession, palette, comparison }) => {
    localStorage.setItem("grove.locale", locale);
    const user = await start(sessionService([]));
    await screen.findByRole("dialog", { name: newSession });
    await user.keyboard("{Escape}");
    const paletteButton = screen.getByRole("button", { name: palette });
    await user.click(paletteButton);
    const field = await screen.findByRole("combobox", { name: palette });
    expect(document.activeElement).toBe(field);
    await user.paste(comparison);
    await screen.findByRole("option", { name: new RegExp(comparison) });
    await user.keyboard("{Enter}");

    const dialog = await screen.findByRole("dialog", { name: comparison });
    expect(screen.getAllByRole("dialog")).toEqual([dialog]);
    expect(document.activeElement).toBe(
      within(dialog).getAllByRole("textbox")[0],
    );
    await user.keyboard("{Escape}");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog", { name: comparison })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(paletteButton));
  },
);

it("テキスト比較を Esc で閉じる前に入力の破棄を確認する", async () => {
  const user = await start(sessionService([]));
  await screen.findByRole("dialog", { name: "新規セッション" });
  await user.keyboard("{Escape}");
  await selectCommand(user, "テキストを比較");
  const dialog = await screen.findByRole("dialog", { name: "テキストを比較" });
  const input = within(dialog).getByRole("textbox", { name: "左のテキスト" });
  await user.click(input);
  await user.paste("閉じる前に残す本文");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "テキストを比較" })).toBe(dialog);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  const confirm = () =>
    screen.getByRole("dialog", { name: "比較の入力を破棄しますか？" });
  await user.click(
    within(confirm()).getByRole("button", { name: "比較へ戻る" }),
  );
  expect(input).toHaveProperty("value", "閉じる前に残す本文");

  await user.keyboard("{Escape}");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  await user.click(
    within(confirm()).getByRole("button", { name: "入力を破棄" }),
  );
  expect(screen.queryByRole("dialog", { name: "テキストを比較" })).toBeNull();
});

it("空のセッション一覧を再取得しても比較中の入力を保持する", async () => {
  const invoke = sessionService([]);
  const listeners = new Set<Parameters<Window["grove"]["on"]>[0]>();
  const user = await start(invoke, {
    on: (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
  });
  await screen.findByRole("dialog", { name: "新規セッション" });
  await user.keyboard("{Escape}");
  await selectCommand(user, "テキストを比較");
  const dialog = within(
    await screen.findByRole("dialog", { name: "テキストを比較" }),
  );
  const before = "更新の前に貼り付けた本文";
  await user.click(dialog.getByRole("textbox", { name: "左のテキスト" }));
  await user.paste(before);

  const listCalls = () =>
    invoke.mock.calls.filter(([method]) => method === "list").length;
  const previousCalls = listCalls();
  act(() => {
    for (const notify of listeners) notify("sessions");
  });
  await waitFor(() => expect(listCalls()).toBeGreaterThan(previousCalls));

  const keptDialog = within(
    screen.getByRole("dialog", { name: "テキストを比較" }),
  );
  expect(
    keptDialog.getByRole("textbox", { name: "左のテキスト" }),
  ).toHaveProperty("value", before);
  expect(screen.queryByRole("dialog", { name: "新規セッション" })).toBeNull();
});

it("端末から空の比較を開くときは新規セッションより優先し、後の要求で入力を上書きしない", async () => {
  let notify = () => {};
  const queue: unknown[] = [{ kind: "comparison", files: [] }];
  const invoke = sessionService([], async (method) => {
    if (method === "takeDesktopOpen") return queue.shift();
    if (method === "discardDesktopOpen") return;
    throw Error(method);
  });
  const user = await start(invoke, {
    onDesktopOpen: (listener) => {
      notify = listener;
      return () => {};
    },
  });
  const comparison = await screen.findByRole("dialog", {
    name: "テキストを比較",
  });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  const left = within(comparison).getByRole("textbox", {
    name: "左のテキスト",
  });
  await user.type(left, "未確定の草稿");
  queue.push({ kind: "comparison", files: [] });
  act(() => notify());
  await within(comparison).findByText(/端末で同じコマンドを実行/);
  expect(left).toHaveProperty("value", "未確定の草稿");
  expect(left.isConnected).toBe(true);
});

it("端末からの比較がなければ登録前の新規セッション画面を開く", async () => {
  await start(
    sessionService([], async () => undefined),
    { onDesktopOpen: () => () => {} },
  );
  expect(
    await screen.findByRole("dialog", { name: "新規セッション" }),
  ).toBeDefined();
});

it("端末の比較要求でファイルを読めないときは入力条件を示す", async () => {
  const queue = [{ kind: "comparison-unavailable" }];
  await start(
    sessionService([], async () => queue.shift()),
    { onDesktopOpen: () => () => {} },
  );
  expect(
    await within(
      await screen.findByRole("dialog", { name: "新規セッション" }),
    ).findByText(/比較.*8 MiB/),
  ).toBeDefined();
  expect(screen.queryByRole("dialog", { name: "ファイルを比較" })).toBeNull();
});

it("作業先が必要なコマンドではセッションを選び直せる案内が出る", async () => {
  const user = await start(sessionService([]));
  const initial = await screen.findByRole("dialog", { name: "新規セッション" });
  await user.click(within(initial).getByRole("button", { name: "キャンセル" }));

  for (const [command, message] of [
    ["Git のコミットを比較", "セッションを選んでください"],
    ["周辺のファイルを開く", "セッションを選んでください。"],
    ["JFR 記録を開く", "セッションを選んでください"],
    ["Docker Compose サービス", "作業中のセッションを選んでください。"],
    ["Docker Compose の実効構成", "作業中のセッションを選んでください。"],
    ["ビルド・テスト", "セッションを選んでください"],
    [
      "作業ツリー内を検索",
      "作業ツリーを検索するにはセッションを開いてください。",
    ],
  ]) {
    await selectCommand(user, command);
    const dialog = await screen.findByRole("dialog", { name: command });
    expect(within(dialog).getByText(message)).toBeTruthy();
    if (command === "作業ツリー内を検索") {
      await user.click(
        within(dialog).getByRole("button", { name: "新規セッション" }),
      );
    } else if (command === "JFR 記録を開く") {
      await user.click(
        within(dialog).getByRole("button", { name: "JFR を閉じる" }),
      );
    } else {
      await user.keyboard("{Escape}");
    }
  }
  expect(
    await screen.findByRole("dialog", { name: "新規セッション" }),
  ).toBeTruthy();
});

it("保存済みセッションを開き、キーボードで依頼欄・変更・ファイルを行き来できる", async () => {
  const renderErrors = vi.spyOn(console, "error");
  const user = await start(sessionService([worktree]));
  const repo = await screen.findByRole("button", {
    name: "新規セッション · " + repository,
  });
  await user.tab();
  expect(document.activeElement).toBe(repo);
  const pathLabel = within(repo).getByText(repository);
  await user.keyboard("{Escape}");
  expect(pathLabel.isConnected).toBe(false);
  await user.keyboard("{Control>}{Enter}{/Control}");
  const prompt = screen.getByRole("textbox", { name: "Codex への依頼" });
  await waitFor(() => expect(document.activeElement).toBe(prompt));
  await user.keyboard("{Control>}{Alt>}f{/Alt}{/Control}");
  expect(screen.getByRole("region", { name: "ファイル一覧" })).toBeTruthy();
  expect(localStorage.getItem("editing")).toBe("true");
  await user.keyboard("{Control>}{Alt>}d{/Alt}{/Control}");
  expect(screen.getByRole("region", { name: "変更ファイル" })).toBeTruthy();
  expect(localStorage.getItem("editing")).toBe("false");
  expect(screen.getByRole("button", { name: "Git stash" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Git の競合" })).toBeTruthy();
  expect(
    renderErrors.mock.calls.some(([message]) =>
      String(message).includes("Encountered two children with the same key"),
    ),
  ).toBe(false);
});

it("横断検索で別の作業ツリーへ移動し、未登録の作業先はパスを表示する", async () => {
  const second = {
    ...worktree,
    id: "tax",
    name: "税額の計算",
    cwd: "/trees/tax",
  };
  const unrelatedTree = "/trees/imported";
  const invoke = sessionService(
    [worktree, second],
    async (method) => {
      if (method === "history") return [];
      throw Error(method);
    },
    { ...detachedHead, trees: [worktree.cwd, second.cwd, unrelatedTree] },
  );
  const user = await start(invoke);
  expect(await screen.findByText(/ブランチ未選択.*bbbbbbbb/)).toBeTruthy();
  await user.keyboard("{Control>}k{/Control}");
  await user.paste(second.cwd);
  await user.click(
    await screen.findByRole("option", { name: /作業ツリー.*\/trees\/tax/ }),
  );
  expect(
    (await screen.findByRole("button", { current: true })).textContent,
  ).toContain(second.name);
  expect(
    await within(screen.getByRole("contentinfo")).findByText(second.cwd),
  ).toBeTruthy();
  expect(await screen.findByText(/ブランチ未選択.*bbbbbbbb/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "すべてを検索" }));
  await user.paste(unrelatedTree);
  await user.click(
    await screen.findByRole("option", {
      name: /作業ツリー.*\/trees\/imported/,
    }),
  );
  const dialog = within(
    await screen.findByRole("dialog", { name: "作業ツリー" }),
  );
  expect(dialog.getByText(unrelatedTree)).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "閉じる" }));
  expect(screen.getByRole("button", { current: true }).textContent).toContain(
    second.name,
  );
});

const gif =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

it("コマンドで開いた画像のパスから隣の画像を選び、同じ画像の再選択では読み直さない", async () => {
  const first = "assets/preview.gif";
  const second = "assets/final.gif";
  const finalGif =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAmvIP///yH5BAAAAAAALAAAAAABAAEAAAIBRAA7";
  const invoke = sessionService(
    [worktree],
    async (method, session, path) => {
      if (method === "history") return [];
      if (method === "image" && session === worktree.id) {
        if (path === first) return gif;
        if (path === second) return finalGif;
      }
      throw Error(method);
    },
    { ...detachedHead, files: [first, second, "archive/final.gif"] },
  );
  const user = await start(invoke);
  await screen.findByRole("button", { current: true });
  const command = "周辺のファイルを開く";
  const nearby = () => within(screen.getByRole("dialog", { name: command }));
  await selectCommand(user, command);
  expect(nearby().getByText(worktree.cwd)).toBeTruthy();
  await user.click(
    nearby().getByRole("button", { name: "フォルダー assets/" }),
  );
  await user.click(nearby().getByRole("button", { name: first }));
  expect(await screen.findByRole("img", { name: first })).toHaveProperty(
    "src",
    gif,
  );
  await user.click(
    screen.getByRole("button", { name: `${command} · ${first}` }),
  );
  expect(nearby().getByRole("button", { current: true, name: first })).toBe(
    document.activeElement,
  );
  expect(
    nearby().queryByRole("button", { name: "archive/final.gif" }),
  ).toBeNull();
  await user.click(nearby().getByRole("button", { name: second }));
  const image = await screen.findByRole("img", { name: second });
  expect(image).toHaveProperty("src", finalGif);
  await user.click(
    screen.getByRole("button", { name: `${command} · ${second}` }),
  );
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("img", { name: second })).toBe(image);
  expect(invoke.mock.calls.filter(([method]) => method === "image")).toEqual([
    ["image", worktree.id, first],
    ["image", worktree.id, second],
  ]);
});

it("横断検索で同じ作業先の画像を開き、ブランチの先端を確認して作業ツリーとの差分を再取得する", async () => {
  const expectedTip = "c".repeat(40);
  const image = "invoice.gif";

  const invoke = sessionService(
    [worktree],
    async (method) => {
      if (method === "history") return [];
      if (method === "image") return gif;
      if (method === "branch")
        return { hash: expectedTip, subject: "請求書を確認する前の状態" };
      throw Error(method);
    },
    { ...detachedHead, files: [image], branches: ["release"] },
  );
  const user = await start(invoke);
  expect(await screen.findByText(/ブランチ未選択.*bbbbbbbb/)).toBeTruthy();
  const search = screen.getByRole("button", { name: "すべてを検索" });
  await user.click(search);
  await user.paste(image);
  await user.click(
    await screen.findByRole("option", { name: /ファイル.*invoice\.gif/ }),
  );
  expect(await screen.findByRole("img", { name: image })).toHaveProperty(
    "src",
    gif,
  );
  expect(invoke).toHaveBeenCalledWith("image", worktree.id, image);
  fireEvent.load(screen.getByRole("img", { name: image }));

  await user.click(search);
  await user.paste("release");
  await user.click(
    await screen.findByRole("option", { name: /ブランチ.*release/ }),
  );
  const branch = within(
    await screen.findByRole("dialog", { name: "ブランチ" }),
  );
  expect(await branch.findByText(/請求書を確認する前の状態/)).toBeTruthy();
  await user.click(branch.getByRole("button", { name: "作業ツリーと比較" }));
  expect(screen.getByRole("region", { name: "変更ファイル" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "changes",
      worktree.id,
      expectedTip,
      head,
      true,
    ),
  );
  await user.click(screen.getByRole("button", { name: "最近開いたファイル" }));
  const recent = within(
    await screen.findByRole("dialog", { name: "最近開いたファイル" }),
  );
  await user.click(recent.getByRole("button", { name: "最近の位置" }));
  const positions = within(
    await screen.findByRole("dialog", { name: "最近の位置" }),
  );
  expect(
    positions.getByText("このセッションに最近の位置はありません。"),
  ).toBeTruthy();
  await user.click(
    positions.getByRole("button", { name: "最近開いたファイル" }),
  );
  const reopened = within(
    await screen.findByRole("dialog", { name: "最近開いたファイル" }),
  );
  await user.click(await reopened.findByRole("button", { name: image }));
  expect(await screen.findByRole("img", { name: image })).toHaveProperty(
    "src",
    gif,
  );
});

it("復旧記録の読み取り失敗を閉じ、設定の再読み込み失敗を開いているダイアログで確認する", async () => {
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method) => {
    if (method === "list") return [];
    if (method === "pendingSessions") throw Error("復旧記録を読み取れません");
    throw Error(method);
  });
  const reloadRenderer = vi.fn().mockRejectedValue(Error("reload failed"));
  const user = await start(invoke, { reloadRenderer });
  const dialog = within(
    await screen.findByRole("dialog", { name: "新規セッション" }),
  );
  await user.click(
    await dialog.findByRole("button", { name: /復旧記録を読み取れません/ }),
  );
  await user.click(dialog.getByRole("button", { name: "キャンセル" }));
  await user.click(screen.getByRole("button", { name: "設定" }));
  const settings = within(await screen.findByRole("dialog", { name: "設定" }));
  await user.selectOptions(
    settings.getByRole("combobox", { name: "言語 / Language" }),
    "en",
  );
  expect(
    await settings.findByRole("button", {
      name: /画面を再読み込みできませんでした/,
    }),
  ).toBeTruthy();
  expect(localStorage.getItem("grove.locale")).toBe("en");
  expect(reloadRenderer).toHaveBeenCalledOnce();
  await user.click(settings.getByRole("button", { name: "閉じる" }));
  await user.click(
    screen.getByRole("button", { name: /画面を再読み込みできませんでした/ }),
  );
  expect(
    screen.queryByRole("button", { name: /画面を再読み込みできませんでした/ }),
  ).toBeNull();
});

it("英語設定で再起動した画面からセッション名を変え、選択中の作業先で変更を確認する", async () => {
  localStorage.setItem("grove.locale", "en");
  const backend = sessionService([worktree]);
  const listeners = new Set<Parameters<Window["grove"]["on"]>[0]>();
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method, ...args) => {
    const result = await backend(method, ...args);
    if (method === "rename" && typeof args[0] === "string")
      for (const listener of listeners) listener(args[0]);
    return result;
  });
  const user = await start(invoke, {
    on: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const selected = await screen.findByRole("button", { current: true });
  expect(selected.textContent).toContain(worktree.name);
  expect(document.documentElement.lang).toBe("en");
  const rename = screen.getByRole("button", { name: "Rename" });
  await user.click(rename);
  const dialog = within(await screen.findByRole("dialog", { name: "Rename" }));
  const input = dialog.getByRole("textbox", { name: "Session name" });
  expect(input).toHaveProperty("value", worktree.name);
  await user.clear(input);
  await user.type(input, "Invoice approval");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole("button", { current: true }).textContent).toContain(
      "Invoice approval",
    ),
  );
  expect(screen.getByRole("contentinfo").textContent).toContain(worktree.cwd);
  expect(invoke.mock.calls.filter(([method]) => method === "rename")).toEqual([
    ["rename", worktree.id, "Invoice approval"],
  ]);
});

it("中断した作業ツリーを復旧して開き、遅れて返った古い一覧に復旧済みの記録を表示しない", async () => {
  const entry = { id: worktree.id, name: worktree.name, cwd: worktree.cwd };
  const older = deferred<(typeof entry)[]>();
  const backend = sessionService([worktree]);
  let recovered = false;
  let pendingReads = 0;
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method, ...args) => {
    if (method === "list" && !recovered) return [];
    if (method === "pendingSessions") {
      pendingReads++;
      if (pendingReads === 2) return older.promise;
      return recovered ? [] : [entry];
    }
    if (method === "create") throw Error("この作業ツリーは復旧できます");
    if (method === "recoverSession" && args[0] === entry.id) {
      recovered = true;
      return worktree;
    }
    return backend(method, ...args);
  });
  const user = await start(invoke);
  const dialog = within(
    await screen.findByRole("dialog", { name: "新規セッション" }),
  );
  await user.type(dialog.getByLabelText("Git リポジトリ"), repository);
  await user.click(dialog.getByRole("button", { name: "セッションを作成" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "復旧できます",
  );
  await user.click(dialog.getByRole("button", { name: "作業ツリーから復旧" }));
  expect(
    (await screen.findByRole("button", { current: true })).textContent,
  ).toContain(worktree.name);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    await within(screen.getByRole("contentinfo")).findByText(worktree.cwd),
  ).toBeTruthy();
  await act(async () => older.resolve([entry]));
  expect(screen.queryByRole("button", { name: "復旧 (1)" })).toBeNull();
  expect(
    invoke.mock.calls.filter(([method]) => method === "recoverSession"),
  ).toEqual([["recoverSession", entry.id]]);
});

it("開いている作業先のビルドは実行内容を確認してから依頼できる", async () => {
  const job = { key: "verify", command: "make verify", group: "Make" };
  const run = deferred<void>();
  const invoke = sessionService([worktree], async (method) => {
    if (method === "jobs") return [job];
    if (method === "run") return run.promise;
    throw Error(method);
  });
  const user = await start(invoke);
  await screen.findByRole("button", { current: true });
  expect(await screen.findByText(/ブランチ未選択.*bbbbbbbb/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "ビルド・テスト" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "ビルド・テスト" }),
  );
  await user.click(await dialog.findByRole("button", { name: /make verify/ }));
  expect(
    dialog.getByText(/作業ツリー内でローカルユーザーの権限で実行します/),
  ).toBeTruthy();
  expect(invoke.mock.calls.filter(([method]) => method === "run")).toHaveLength(
    0,
  );
  await user.click(dialog.getByRole("button", { name: "実行する" }));
  expect(invoke.mock.calls.filter(([method]) => method === "run")).toEqual([
    ["run", worktree.id, "", [], job.key],
  ]);
  expect(screen.getByRole("dialog", { name: "ビルド・テスト" })).toBeTruthy();
  await act(async () => run.resolve());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { current: true }).textContent).toContain(
    worktree.name,
  );
});

it("依存関係・コミット比較・JFR の入口は、選択中のセッションに処理を依頼する", async () => {
  const invoke = sessionService([worktree], async (method) => {
    if (method === "plan") return { rows: [], active: 0 };
    if (method === "gitRevisionRefs") return ["refs/heads/release"];
    if (method === "chooseJfr") return { kind: "jdkUnavailable" };
    throw Error(method);
  });
  const user = await start(invoke);
  await screen.findByRole("button", { current: true });

  await user.click(screen.getByRole("button", { name: "依存関係" }));
  const plan = within(await screen.findByRole("dialog", { name: "依存関係" }));
  expect(
    plan.getByRole("heading", { name: /タスクの依存関係.*請求書の確認/ }),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("plan", {
    kind: "read",
    task: worktree.id,
  });
  await user.keyboard("{Escape}");

  const compare = screen.getByRole("button", { name: "Git のコミットを比較" });
  await user.click(compare);
  const revisions = within(
    await screen.findByRole("dialog", { name: "Git のコミットを比較" }),
  );
  expect(
    revisions.getByRole("textbox", { name: "比較元のコミット ID" }),
  ).toHaveProperty("value", base);
  expect(
    await revisions.findAllByRole("option", { name: "release" }),
  ).toHaveLength(2);
  expect(invoke).toHaveBeenCalledWith("gitRevisionRefs", worktree.id);
  await user.keyboard("{Escape}");

  await user.click(screen.getByRole("button", { name: "JFR 記録を開く" }));
  const recording = within(
    await screen.findByRole("dialog", { name: "JFR 記録を開く" }),
  );
  await user.click(
    await recording.findByRole("button", { name: "記録を選んで分析" }),
  );
  expect(
    await recording.findByText(/JDK 17 以降の java を利用できません/),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "chooseJfr",
    worktree.id,
    expect.any(String),
  );
  await user.click(recording.getByRole("button", { name: "JFR を閉じる" }));
  expect(screen.getByRole("button", { current: true }).textContent).toContain(
    worktree.name,
  );
});

it("Docker Compose の状態を確認する対象を選び、同じ作業ツリーに戻る", async () => {
  const invoke = sessionService([worktree], async (method) => {
    if (method === "composeStatus")
      return {
        kind: "status",
        context: { name: "desktop", host: "unix:///docker.sock" },
        containers: [],
      };
    throw Error(method);
  });
  const user = await start(invoke);
  await screen.findByRole("button", { current: true });
  await selectCommand(user, "Docker Compose サービス");
  const compose = within(
    await screen.findByRole("dialog", { name: "Docker Compose サービス" }),
  );
  expect(compose.getByText(worktree.cwd)).toBeTruthy();
  await user.click(compose.getByRole("button", { name: "状態を取得" }));
  expect(
    await compose.findByText(
      "この作業ツリーを使う Compose コンテナが見つかりません。",
    ),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "composeStatus",
    worktree.id,
    expect.any(String),
  );
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { current: true }).textContent).toContain(
    worktree.name,
  );
});

it("セッションで検出した Compose ファイルをコマンドパレットから確認する", async () => {
  const invoke = sessionService(
    [worktree],
    async (method) => {
      if (method === "composeConfig")
        return { kind: "config", project: "invoices", services: [] };
      throw Error(method);
    },
    { ...detachedHead, files: ["docker-compose.yml"] },
  );
  const user = await start(invoke);
  await screen.findByRole("button", { current: true });
  await selectCommand(user, "Docker Compose の実効構成");
  const compose = within(
    await screen.findByRole("dialog", { name: "Docker Compose の実効構成" }),
  );
  expect(
    compose.getByRole("textbox", { name: "設定ファイル（上から適用）" }),
  ).toHaveProperty("value", "docker-compose.yml");
  await user.click(compose.getByRole("button", { name: "構成を取得" }));
  expect(await compose.findByText("有効なサービスはありません。")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "composeConfig",
    worktree.id,
    expect.any(String),
    {
      files: ["docker-compose.yml"],
      profiles: [],
    },
  );
  await user.keyboard("{Escape}");
  expect(
    screen.queryByRole("dialog", { name: "Docker Compose の実効構成" }),
  ).toBeNull();
  expect(screen.getByRole("button", { current: true }).textContent).toContain(
    worktree.name,
  );
});

const summaryPlugin: Installed = {
  plugin: {
    api: 1,
    id: "example.invoices",
    name: "請求書の集計",
    version: "1.0.0",
    description: "作業内容の一覧を作る",
    permissions: ["session", "changes"],
    commands: [{ id: "summary", title: "集計する" }],
    settings: [],
    preview: [],
    source:
      "function activate({ session, changes }) { return session.name + changes.length }",
  },
  enabled: true,
  projects: {},
  settings: {},
};

function loadInstalledPlugins(entries: Installed[]) {
  const saved = JSON.stringify(entries);
  vi.stubGlobal("indexedDB", {
    open() {
      const request = {
        result: {
          close() {},
          transaction() {
            return {
              objectStore: () => ({
                get() {
                  const read: { result: string; onsuccess?: () => void } = {
                    result: saved,
                  };
                  queueMicrotask(() => read.onsuccess?.());
                  return read;
                },
              }),
            };
          },
        },
        onsuccess: undefined as (() => void) | undefined,
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
}

it("プラグインに安全に渡せない変更パスがあるときは実行せず、管理画面で有効状態を確認できる", async () => {
  loadInstalledPlugins([summaryPlugin]);
  const backend = sessionService([worktree]);
  const user = await start((method, ...args) =>
    method === "changes"
      ? Promise.resolve([{ unsupportedLabel: "読めない名前の変更" }])
      : backend(method, ...args),
  );
  expect(await screen.findByText("読めない名前の変更")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "プラグイン" }));
  const manager = within(
    await screen.findByRole("dialog", { name: "プラグイン" }),
  );
  expect(
    await manager.findByRole("heading", { name: /請求書の集計/ }),
  ).toBeTruthy();
  await user.keyboard("{Escape}");
  await selectCommand(user, "請求書の集計");
  const warning = await screen.findByRole("button", {
    name: /UTF-8 で読めない変更パスをプラグインに渡せません/,
  });
  expect(screen.queryByRole("dialog", { name: "プラグインの結果" })).toBeNull();
  await user.click(warning);
  expect(warning.isConnected).toBe(false);
});

it("比較完了前のプラグイン実行を止め、完了後に現在のセッションと変更一覧を渡す", async () => {
  loadInstalledPlugins([summaryPlugin]);
  vi.stubGlobal("MessageChannel", MessageChannel);
  Object.defineProperty(HTMLIFrameElement.prototype, "sandbox", {
    configurable: true,
    get(this: HTMLIFrameElement) {
      return { add: (token: string) => this.setAttribute("sandbox", token) };
    },
  });
  const comparison = deferred<{ path: string; status: string }[]>();
  const preview = deferred<never>();
  const backend = sessionService([worktree], (method) => {
    if (method === "diff") return preview.promise;
    return Promise.reject(Error(method));
  });
  let port: MessagePort | undefined;
  try {
    const user = await start((method, ...args) =>
      method === "changes" ? comparison.promise : backend(method, ...args),
    );
    await screen.findByRole("button", { current: true });
    await selectCommand(user, "請求書の集計");
    const warning = await screen.findByRole("button", {
      name: /セッションを選択し、比較が完了してから実行してください/,
    });
    expect(
      screen.queryByRole("dialog", { name: "プラグインの結果" }),
    ).toBeNull();
    await user.click(warning);

    await act(async () =>
      comparison.resolve([{ path: "invoice.ts", status: "M" }]),
    );
    expect(await screen.findByRole("button", { name: "変更 1" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "コマンドパレット" }));
    const palette = within(
      await screen.findByRole("dialog", { name: "コマンドパレット" }),
    );
    await user.paste("請求書の集計");
    const option = await palette.findByRole("option", { name: /請求書の集計/ });
    expect(option.title).toBe(
      "請求書の集計 · 集計する (example.invoices.summary)",
    );
    await user.click(option);
    const result = within(
      await screen.findByRole("dialog", { name: "プラグインの結果" }),
    );
    const frame = document.querySelector("iframe");
    if (!frame?.contentWindow) throw Error("プラグインの実行画面がありません");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    const post = vi
      .spyOn(frame.contentWindow, "postMessage")
      .mockImplementation(() => {});
    fireEvent.load(frame);
    expect(post).toHaveBeenCalledExactlyOnceWith(
      {
        source: summaryPlugin.plugin.source,
        validate: false,
        input: {
          command: "summary",
          settings: {},
          session: { name: worktree.name, state: worktree.state },
          changes: [{ path: "invoice.ts", status: "M" }],
        },
      },
      "*",
      [expect.any(MessagePort)],
    );
    const [, , transferred] = post.mock.calls[0] as unknown[];
    if (!Array.isArray(transferred) || !(transferred[0] instanceof MessagePort))
      throw Error("プラグインへの返信口がありません");
    port = transferred[0];
    port.postMessage("請求書の変更は1件です");
    expect(await result.findByText("請求書の変更は1件です")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "プラグインの結果" }),
    ).toBeNull();
  } finally {
    port?.close();
    Reflect.deleteProperty(HTMLIFrameElement.prototype, "sandbox");
  }
});

it("スクラッチの読み込みを待っている間も戻れ、読み込みに失敗したら再起動を案内する", async () => {
  const resource = deferred<void>();
  vi.doMock("./features/scratch/ScratchNotes.tsx", async () => {
    await resource.promise;
    throw Error("scratch module unavailable");
  });
  try {
    const user = await start(sessionService([worktree]));
    const scratch = screen.getByRole("button", { name: "スクラッチ" });
    await user.click(scratch);
    const loading = within(
      await screen.findByRole("dialog", { name: "スクラッチ" }),
    );
    expect(loading.getByText("スクラッチを読み込み中…")).toBeTruthy();
    await user.click(loading.getByText("閉じる"));
    expect(screen.queryByRole("dialog", { name: "スクラッチ" })).toBeNull();
    await user.click(scratch);
    await act(async () => resource.resolve());
    const warning = await screen.findByText(
      /作業を保存してから Grove を再起動してください。/,
    );
    expect(warning.getAttribute("role")).toBe("alert");
    const failed = within(screen.getByRole("dialog", { name: "スクラッチ" }));
    await user.click(failed.getByText("閉じる"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(scratch);
  } finally {
    vi.doUnmock("./features/scratch/ScratchNotes.tsx");
    resource.resolve();
  }
});

it("スクラッチはセッションの作業先を保ったまま開き、閉じられる", async () => {
  vi.doMock("./features/scratch/ScratchEditor.tsx", () => ({
    defaultScratchLanguage: "plaintext",
    scratchLanguages: [{ id: "plaintext", label: "プレーンテキスト" }],
    ScratchEditor() {
      throw Error("ノートがない状態ではエディターを開きません");
    },
  }));
  const readNotes = deferred<void>();
  vi.stubGlobal("indexedDB", {
    open(name: string) {
      if (name !== "grove-scratch-notes")
        throw Error("データベースを開けません");
      const request: {
        onsuccess?: () => void;
        result: { close(): void; transaction(): unknown };
      } = {
        result: {
          close() {},
          transaction() {
            const transaction: {
              oncomplete?: () => void;
              objectStore(): { getAll(): { result: never[] } };
            } = {
              objectStore() {
                return { getAll: () => ({ result: [] }) };
              },
            };
            queueMicrotask(() => {
              transaction.oncomplete?.();
              readNotes.resolve();
            });
            return transaction;
          },
        },
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
  try {
    const user = await start(sessionService([worktree]));
    await user.click(screen.getByRole("button", { name: "スクラッチ" }));
    await readNotes.promise;
    expect(
      await screen.findByText("スクラッチはまだありません。"),
    ).toBeTruthy();
    const dialog = within(screen.getByRole("dialog", { name: "スクラッチ" }));
    await user.click(dialog.getByText("閉じる"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { current: true }).textContent).toContain(
      worktree.name,
    );
    expect(screen.getByRole("contentinfo").textContent).toContain(worktree.cwd);
  } finally {
    vi.doUnmock("./features/scratch/ScratchEditor.tsx");
  }
});

it("Quint のビルド操作から選んだセッションの定義を開き、読み取り失敗を確認できる", async () => {
  const spec = "Invoices.qnt";
  const invoke = sessionService(
    [worktree],
    async (method) => {
      if (method === "jobs") return [];
      if (method === "readEditorText")
        throw Error("Quint の定義を読み取れません");
      throw Error(method);
    },
    { ...detachedHead, files: [spec] },
  );
  const user = await start(invoke);
  await screen.findByText(/ブランチ未選択.*bbbbbbbb/);
  await user.click(screen.getByRole("button", { name: "ビルド・テスト" }));
  const tasks = within(
    await screen.findByRole("dialog", { name: "ビルド・テスト" }),
  );
  await user.click(tasks.getByRole("button", { name: /Quint の仕様と実装/ }));
  expect(tasks.getByRole("combobox", { name: "Quint 定義" })).toHaveProperty(
    "value",
    spec,
  );
  await user.click(tasks.getByRole("button", { name: "定義を開く" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  const failure = await screen.findByText(
    "Error: Quint の定義を読み取れません",
  );
  expect(failure.getAttribute("role")).toBe("alert");
  expect(invoke).toHaveBeenCalledWith("readEditorText", worktree.id, spec);
});

it("別の同名セッションへ移動してもブックマークの保存失敗を元の作業先付きで知らせる", async () => {
  const files = ["invoice.gif"];
  const save = deferred<void>();
  const second = { ...worktree, id: "other-project", cwd: "/trees/other" };
  const startedSaving = vi.fn();
  vi.stubGlobal("indexedDB", {
    open(name: string) {
      const request: {
        onsuccess?: () => void;
        onerror?: () => void;
        error?: Error;
        result: {
          close(): void;
          transaction(store: string, mode?: IDBTransactionMode): unknown;
        };
      } = {
        result: {
          close() {},
          transaction(_store, mode = "readonly") {
            const transaction: {
              oncomplete?: () => void;
              onabort?: () => void;
              objectStore(): unknown;
            } = {
              objectStore: () => ({
                get() {
                  const read: { result: string[]; onsuccess?: () => void } = {
                    result: [],
                  };
                  queueMicrotask(() => {
                    read.onsuccess?.();
                    if (mode === "readonly") transaction.oncomplete?.();
                  });
                  return read;
                },
                put(paths: string[], session: string) {
                  startedSaving(paths, session);
                  void save.promise.then(() => transaction.onabort?.());
                },
              }),
            };
            return transaction;
          },
        },
      };
      queueMicrotask(() => {
        if (name === "grove-file-bookmarks") request.onsuccess?.();
        else {
          request.error = Error("unavailable");
          request.onerror?.();
        }
      });
      return request;
    },
  });
  const backend = sessionService(
    [worktree, second],
    async (method) => {
      if (method === "image") return gif;
      throw Error(method);
    },
    { ...detachedHead, files },
  );
  const user = await start(backend);
  await user.click(screen.getByRole("button", { name: "ファイル" }));
  await user.click(
    await within(
      screen.getByRole("region", { name: "ファイル一覧" }),
    ).findByRole("button", { name: files[0] }),
  );
  await screen.findByRole("img", { name: files[0] });
  const bookmark = screen.getByRole("button", {
    name: `ブックマークに追加 · ${files[0]}`,
  });
  await waitFor(() => expect(bookmark).toHaveProperty("disabled", false));
  await user.click(bookmark);
  expect(startedSaving).toHaveBeenCalledExactlyOnceWith(files, worktree.id);
  await user.click(
    within(screen.getByRole("region", { name: "セッション一覧" })).getByTitle(
      second.cwd,
    ),
  );
  await act(async () => save.resolve());
  expect(
    await screen.findByRole("button", {
      name: /請求書の確認 \(\/trees\/invoices\).*invoice\.gif.*追加できませんでした/,
    }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { current: true }).title).toBe(second.cwd);
});

it("作業ツリーの置換プレビュー中は検索画面に留まり、失敗後に閉じて TODO 検索へ移動できる", async () => {
  const preview = deferred<void>();
  const match = {
    session: worktree.id,
    path: "invoice.ts",
    line: 1,
    column: 14,
    version: "a".repeat(64),
    identity: "b".repeat(64),
    before: "const rate = ",
    match: "OLD_RATE",
    after: ";",
  };
  const invoke = sessionService([worktree], async (method) => {
    if (method === "history") return [];
    if (method === "textReplacementStatus") return undefined;
    if (method === "searchText") return { matches: [match], omitted: 0 };
    if (method === "searchTodos") return { matches: [], omitted: 0 };
    if (method === "previewTextReplacement") {
      await preview.promise;
      throw Error("file changed");
    }
    throw Error(method);
  });
  const user = await start(invoke);
  const search = screen.getByRole("button", { name: "すべてを検索" });
  await user.click(search);
  const palette = within(
    await screen.findByRole("dialog", { name: "すべてを検索" }),
  );
  await user.click(palette.getByRole("button", { name: "作業ツリー内を検索" }));
  const replacement = within(
    await screen.findByRole("dialog", { name: "作業ツリー内を検索" }),
  );
  await user.type(
    replacement.getByRole("combobox", { name: "本文を検索" }),
    "OLD_RATE",
  );
  await user.click(replacement.getByRole("button", { name: "検索" }));
  await user.click(
    await replacement.findByRole("button", { name: "置換対象を選ぶ" }),
  );
  await user.click(
    replacement.getByRole("checkbox", { name: "invoice.ts の表示中の一致行" }),
  );
  await user.type(
    replacement.getByRole("textbox", { name: "置換する文字列" }),
    "NEW_RATE",
  );
  await user.click(replacement.getByRole("button", { name: "差分を確認" }));
  await user.keyboard("{Escape}");
  expect(
    screen.getByRole("dialog", { name: "作業ツリー内を検索" }),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("previewTextReplacement", worktree.id, {
    query: "OLD_RATE",
    replacement: "NEW_RATE",
    rows: [
      {
        path: match.path,
        line: match.line,
        version: match.version,
        identity: match.identity,
      },
    ],
  });
  await act(async () => preview.resolve());
  expect((await replacement.findByRole("alert")).textContent).toContain(
    "差分を作れませんでした。",
  );
  expect(
    invoke.mock.calls.some(([method]) => method === "applyTextReplacement"),
  ).toBe(false);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();

  await user.click(search);
  const reopened = within(
    await screen.findByRole("dialog", { name: "すべてを検索" }),
  );
  await user.click(reopened.getByRole("button", { name: "TODO・FIXME" }));
  const todo = within(
    await screen.findByRole("dialog", { name: "TODO・FIXME" }),
  );
  await user.click(todo.getByRole("button", { name: "検索" }));
  expect(await todo.findByText("表示できる一致はありません")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "searchTodos",
    worktree.id,
    expect.anything(),
    undefined,
    expect.any(String),
  );
});

it("ターミナルを閉じたり作業先を切り替えたりしても別の端末と取り違えない", async () => {
  vi.doMock("@xterm/xterm", () => ({
    Terminal: class {
      static strings = {};
      loadAddon() {}
      open() {}
      focus() {}
      onData() {}
      dispose() {}
    },
  }));
  vi.doMock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
  try {
    const second = {
      ...worktree,
      id: "tax",
      name: "税額を集計する",
      cwd: "/trees/tax",
    };
    const user = await start(sessionService([worktree, second]));
    const toggle = screen.getByRole("button", {
      name: "ターミナルの表示切り替え",
    });
    await user.click(toggle);
    const firstTerminal = await screen.findByRole("region", {
      name: "ターミナル",
    });
    expect(
      screen.getByRole("separator", { name: "ターミナルの高さ" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /税額を集計する/ }));
    expect(await screen.findByRole("region", { name: "ターミナル" })).not.toBe(
      firstTerminal,
    );
    expect(firstTerminal.isConnected).toBe(true);
    await user.click(screen.getByRole("button", { name: /請求書の確認/ }));
    expect(screen.getByRole("region", { name: "ターミナル" })).toBe(
      firstTerminal,
    );
    await user.keyboard("{Control>}`{/Control}");
    expect(screen.queryByRole("region", { name: "ターミナル" })).toBeNull();
    await user.click(toggle);
    expect(screen.getByRole("region", { name: "ターミナル" })).toBe(
      firstTerminal,
    );
  } finally {
    vi.doUnmock("@xterm/xterm");
    vi.doUnmock("@xterm/addon-fit");
  }
});

it("変更前のレビューコメントから記録された版へ戻り、同じファイルの作業版も開ける", async () => {
  localStorage.setItem("split", "false");
  const pinned = "d".repeat(40);
  const image = "invoice.gif";

  const note: Note = {
    id: "review",
    sid: worktree.id,
    path: image,
    oldPath: image,
    base,
    target: pinned,
    side: "old",
    start: 1,
    end: 1,
    code: "元の画像",
    text: "この版に添付されていた画像",
    sent: 1,
    delivery: "sent",
    retryToken: "",
  };
  const diff = deferred<never>();
  const backend = sessionService(
    [worktree],
    async (method) => {
      if (method === "diff") return diff.promise;
      if (method === "image") return gif;
      throw Error(method);
    },
    { ...detachedHead, files: [image] },
  );
  const invoke = vi.fn<Window["grove"]["invoke"]>((method, ...args) => {
    if (method === "detail")
      return Promise.resolve({
        events: [],
        notes: [note],
        points: [],
        asks: [],
      });
    if (method === "changes")
      return Promise.resolve([{ status: "M", path: image }]);
    return backend(method, ...args);
  });
  const user = await start(invoke);
  await user.click(await screen.findByRole("button", { name: "レビュー 1" }));
  await user.click(
    screen.getByRole("button", { name: /invoice\.gif.*変更前.*1 行目/ }),
  );
  expect(screen.getByRole("combobox", { name: "比較先" })).toHaveProperty(
    "value",
    pinned,
  );
  expect(
    screen
      .getByRole("button", { name: "左右に並べる" })
      .classList.contains("selected"),
  ).toBe(true);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "diff",
      worktree.id,
      base,
      pinned,
      image,
      image,
    ),
  );
  await user.click(screen.getByRole("button", { name: "エディターで開く" }));
  expect(await screen.findByRole("img", { name: image })).toHaveProperty(
    "src",
    gif,
  );
  expect(invoke).toHaveBeenCalledWith("image", worktree.id, image);

  await user.click(screen.getByRole("button", { name: "変更 1" }));
  expect(screen.getByRole("region", { name: "変更ファイル" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "変更を再読み込み" }));
  expect(screen.getByRole("combobox", { name: "比較先" })).toHaveProperty(
    "value",
    "",
  );
  await user.click(screen.getByRole("button", { name: "ファイル" }));
  expect(screen.getByRole("region", { name: "ファイル一覧" })).toBeTruthy();
});

it("セッションがなくても新規セッション画面から Spring Initializr の生成に進める", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "list" || method === "pendingSessions") return [];
    if (method === "springProjectStatus")
      return { supported: true, engineAvailable: true };
    if (method === "springInitializrOptions")
      return {
        groupId: "com.example",
        artifactId: "demo",
        bootVersion: {
          default: "4.2.1",
          values: [{ id: "4.2.1", name: "4.2.1" }],
        },
        javaVersion: { default: "21", values: [{ id: "21", name: "21" }] },
        dependencies: [],
        dependencyLimit: 128,
      };
    return undefined;
  });
  const user = await start(invoke);
  const sessionDialog = await screen.findByRole("dialog", {
    name: "新規セッション",
  });
  await user.click(
    within(sessionDialog).getByRole("button", {
      name: "Spring Initializr で作成",
    }),
  );
  const springDialog = await screen.findByRole("dialog", {
    name: "Spring Initializr で作成",
  });
  const load = within(springDialog).getByRole("button", {
    name: "作成オプションを読み込む",
  });
  expect(invoke).not.toHaveBeenCalledWith("springInitializrOptions");
  await user.click(load);
  expect(
    invoke.mock.calls.filter(([key]) => key === "springInitializrOptions"),
  ).toEqual([["springInitializrOptions"]]);
  expect(
    await within(springDialog).findByRole("combobox", { name: "Spring Boot" }),
  ).toHaveProperty("value", "4.2.1");
});

it("Spring プロジェクトの初期コミットを作ってセッションのリポジトリに指定できる", async () => {
  const invoke = sessionService([], async (method) => {
    if (method === "springProjectStatus")
      return { supported: true, engineAvailable: true };
    if (method === "springInitializrOptions")
      return {
        groupId: "com.example",
        artifactId: "demo",
        bootVersion: {
          default: "4.2.1",
          values: [{ id: "4.2.1", name: "4.2.1" }],
        },
        javaVersion: { default: "21", values: [{ id: "21", name: "21" }] },
        dependencies: [
          { name: "Web", values: [{ id: "web", name: "Spring Web" }] },
        ],
        dependencyLimit: 128,
      };
    if (method === "chooseSpringProjectParent")
      return { id: "selected-parent", path: "/projects" };
    if (method === "createSpringProject")
      return { kind: "created", path: "/projects/demo" };
    throw Error(method);
  });
  const user = await start(invoke);
  const initial = within(
    await screen.findByRole("dialog", { name: "新規セッション" }),
  );
  await user.click(
    initial.getByRole("button", { name: "Spring Initializr で作成" }),
  );
  const dialog = within(
    await screen.findByRole("dialog", { name: "Spring Initializr で作成" }),
  );
  await user.click(
    dialog.getByRole("button", { name: "作成オプションを読み込む" }),
  );
  await user.click(
    await dialog.findByRole("button", { name: "親フォルダーを選択" }),
  );
  expect(dialog.getByText("/projects/demo", { exact: true })).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith(
    "createSpringProject",
    expect.anything(),
  );
  await user.click(
    dialog.getByRole("button", { name: "作成して初期コミット" }),
  );
  expect(invoke).toHaveBeenCalledWith("createSpringProject", {
    artifactId: "demo",
    groupId: "com.example",
    bootVersion: "4.2.1",
    javaVersion: "21",
    dependencies: [],
    parentId: "selected-parent",
  });
  await user.click(
    await dialog.findByRole("button", { name: "新規セッションに使う" }),
  );
  const ready = within(
    await screen.findByRole("dialog", { name: "新規セッション" }),
  );
  expect(ready.getByRole("textbox", { name: "Git リポジトリ" })).toHaveProperty(
    "value",
    "/projects/demo",
  );
});

it("起動時に読めない要求の次の比較が届くまで新規セッションを開かない", async () => {
  const next = deferred<unknown>();
  const queue: unknown[] = [{ kind: "comparison-unavailable" }, next.promise];
  await start(
    sessionService([], async (method) =>
      method === "takeDesktopOpen" ? queue.shift() : undefined,
    ),
    { onDesktopOpen: () => () => {} },
  );
  await waitFor(() => expect(queue).toHaveLength(0));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => next.resolve({ kind: "comparison", files: [] }));
  expect(screen.getByRole("dialog", { name: "テキストを比較" })).toBeDefined();
});

it("比較を閉じた後に届いた端末の応答で比較を開き直さない", async () => {
  const next = deferred<unknown>();
  const queue: unknown[] = [{ kind: "comparison", files: [] }, next.promise];
  const user = await start(
    sessionService([], async (method) =>
      method === "takeDesktopOpen" ? queue.shift() : undefined,
    ),
    { onDesktopOpen: () => () => {} },
  );
  await waitFor(() => expect(queue).toHaveLength(0));
  const dialog = screen.getByRole("dialog", { name: "テキストを比較" });
  await user.click(
    within(dialog).getByRole("button", { name: "比較を閉じる" }),
  );
  expect(dialog.isConnected).toBe(false);
  await act(async () => next.resolve({ kind: "comparison", files: [] }));
  expect(screen.queryByRole("dialog", { name: "テキストを比較" })).toBeNull();
  expect(
    screen.getAllByText(/画面または編集状態が変わったため/).length,
  ).toBeGreaterThan(0);
});
