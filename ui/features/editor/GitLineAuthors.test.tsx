// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { GitLineAuthors } from "./GitLineAuthors.tsx";

const tip = "a".repeat(40);
const origin = {
  kind: "commit",
  commit: "b".repeat(40),
  path: "old/config.txt",
  line: 7,
  author: "Mika",
  subject: "既定値を更新",
  authoredAt: Date.UTC(2026, 9, 2, 10, 15),
} as const;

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

it("エディターと同じ本文を要求し、選択した行の変更者とコミット件名を表示する", async () => {
  const invoke = vi.fn(async () => ({
    kind: "authors",
    tip,
    first: 1,
    total: 2,
    changed: false,
    rows: [
      { text: "# config", origin: { kind: "shallow" } },
      { text: "enabled = true", origin },
    ],
  }));
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source={"# config\nenabled = true\n"}
      line={2}
      close={vi.fn()}
    />,
  );

  await screen.findByRole("dialog", { name: "行ごとの変更者" });
  expect(invoke).toHaveBeenCalledWith(
    "gitLineAuthors",
    "review",
    "config.txt",
    { tip: null, source: "# config\nenabled = true\n", line: 2 },
    expect.stringMatching(/^[\da-f-]{36}$/),
  );
  expect(await screen.findByText("enabled = true")).toBeTruthy();
  expect(screen.getByText("既定値を更新")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "2行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
});

it("未コミットの本文とは対応付けず、固定した版の先頭から別のページと行へ移動する", async () => {
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitCommitHistoryCancel") return;
    if (
      args[2] &&
      typeof args[2] === "object" &&
      "tip" in args[2] &&
      (args[2].tip === null || ("line" in args[2] && args[2].line === 100))
    )
      return {
        kind: "authors",
        tip,
        first: 1,
        total: 102,
        changed: args[2].tip === null,
        rows: Array.from({ length: 100 }, (_, index) => ({
          text: `本文 ${index + 1}`,
          origin,
        })),
      };
    return {
      kind: "authors",
      tip,
      first: 101,
      total: 102,
      changed: false,
      rows: [
        { text: "本文 101", origin },
        { text: "本文 102", origin },
      ],
    };
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source="uncommitted"
      line={82}
      close={vi.fn()}
    />,
  );

  expect(
    await screen.findByText(/編集中の本文とコミット済みの本文が異なります/),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "1行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
  expect(screen.getAllByRole("row")).toHaveLength(101);
  fireEvent.click(screen.getByRole("button", { name: "次のページ" }));
  expect(
    await screen.findByRole("button", { name: "101行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
  expect(invoke).toHaveBeenCalledWith(
    "gitLineAuthors",
    "review",
    "config.txt",
    { tip, source: null, line: 101 },
    expect.any(String),
  );
  expect(screen.queryByRole("button", { name: "1行目 Mika" })).toBeNull();
  const lineField = screen.getByRole("textbox", { name: "行番号" });
  fireEvent.change(lineField, { target: { value: "103" } });
  expect(
    screen.getByRole("button", { name: "行へ移動" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(lineField, { target: { value: "102" } });
  expect(
    fireEvent.keyDown(lineField, { key: "Enter", isComposing: true }),
  ).toBe(false);
  expect(fireEvent.keyDown(lineField, { key: "Enter" })).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "行へ移動" }));
  expect(
    screen.getByRole("button", { name: "102行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitLineAuthors"),
  ).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "前のページ" }));
  expect(
    await screen.findByRole("button", { name: "100行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
  fireEvent.click(screen.getByRole("button", { name: "1行目 Mika" }));
  expect(
    screen.getByRole("button", { name: "1行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
});

it("改名前の版と直前の版を開き、戻ると元の行を再選択する", async () => {
  const previous = { commit: "c".repeat(40), path: "first/config.txt" };
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitCommitHistoryCancel") return;
    const [session, path] = args;
    if (method !== "gitLineAuthors" || session !== "review")
      throw Error(method);
    if (path === "config.txt")
      return {
        kind: "authors",
        tip,
        first: 1,
        total: 2,
        changed: false,
        rows: [
          { text: "# config", origin: { kind: "shallow" } },
          { text: "enabled = true", origin: { ...origin, previous } },
        ],
      };
    if (path === origin.path)
      return {
        kind: "authors",
        tip: origin.commit,
        first: 1,
        total: 7,
        changed: false,
        rows: Array.from({ length: 7 }, (_, index) => ({
          text: `旧版の本文 ${index + 1}`,
          origin,
        })),
      };
    return {
      kind: "authors",
      tip: previous.commit,
      first: 1,
      total: 1,
      changed: false,
      rows: [{ text: "最初の本文", origin: { kind: "shallow" } }],
    };
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source={"# config\nenabled = true\n"}
      line={2}
      close={vi.fn()}
    />,
  );

  fireEvent.click(
    await screen.findByRole("button", { name: "変更時の版を開く" }),
  );
  expect(await screen.findByText("旧版の本文 7")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "gitLineAuthors",
    "review",
    "old/config.txt",
    { tip: origin.commit, source: null, line: 7 },
    expect.any(String),
  );
  expect(
    screen.getByRole("button", { name: "7行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
  fireEvent.click(screen.getByRole("button", { name: "前に表示した版に戻る" }));
  expect(
    await screen.findByRole("button", { name: "2行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
  expect(invoke).toHaveBeenCalledWith(
    "gitLineAuthors",
    "review",
    "config.txt",
    { tip, source: null, line: 2 },
    expect.any(String),
  );

  fireEvent.click(screen.getByRole("button", { name: "直前の版を開く" }));
  expect(await screen.findByText("最初の本文")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "gitLineAuthors",
    "review",
    "first/config.txt",
    { tip: previous.commit, source: null, line: 1 },
    expect.any(String),
  );
  expect(
    screen.getByText(/浅いクローンのため、この行の変更者を特定できません/),
  ).toBeTruthy();
});

it("選択行を変更したコミットの差分を開き、戻ると同じ行の差分ボタンに戻る", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "gitLineAuthorChanges")
      return {
        kind: "comparison",
        before: "d".repeat(40),
        after: origin.commit,
        files: [],
        root: false,
        parentCount: 1,
      };
    if (method === "gitCommitHistoryCancel") return;
    return {
      kind: "authors",
      tip,
      first: 1,
      total: 1,
      changed: false,
      rows: [
        {
          text: "enabled = true",
          origin: {
            ...origin,
            previous: { commit: "d".repeat(40), path: "rates.txt" },
          },
        },
      ],
    };
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source="enabled = true"
      line={1}
      close={vi.fn()}
    />,
  );

  fireEvent.click(
    await screen.findByRole("button", { name: "コミットの差分を開く" }),
  );
  const filter = await screen.findByRole<HTMLInputElement>("textbox", {
    name: "ファイルまたはフォルダー",
  });
  expect(screen.getByText("行の変更前の親")).toBeTruthy();
  expect(filter.value).toBe(origin.path);
  expect(invoke).toHaveBeenCalledWith(
    "gitLineAuthorChanges",
    "review",
    origin.commit,
    "d".repeat(40),
    expect.any(String),
  );
  fireEvent.click(screen.getByRole("button", { name: "行の一覧に戻る" }));
  expect(
    screen.getByRole("button", { name: "1行目 Mika", pressed: true }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "コミットの差分を開く" })).toBe(
    document.activeElement,
  );
});

it("取り消した要求の遅い応答を捨て、再試行の結果だけを表示する", async () => {
  const initial = deferred<unknown>();
  const retry = deferred<unknown>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(() => initial.promise)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => retry.promise);
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source="current"
      line={1}
      close={vi.fn()}
    />,
  );

  const oldRequest = invoke.mock.calls[0][4];
  fireEvent.click(screen.getByRole("button", { name: "読み込みを中止" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryCancel",
    "review",
    oldRequest,
  );
  const retryButton = screen.getByRole("button", { name: "再試行" });
  expect(retryButton).toBe(document.activeElement);
  fireEvent.click(retryButton);
  expect(invoke.mock.calls[2][4]).not.toBe(oldRequest);

  await act(async () =>
    retry.resolve({
      kind: "authors",
      tip,
      first: 1,
      total: 1,
      changed: false,
      rows: [{ text: "再試行した本文", origin }],
    }),
  );
  await act(async () =>
    initial.resolve({
      kind: "authors",
      tip,
      first: 1,
      total: 1,
      changed: false,
      rows: [{ text: "取り消した本文", origin }],
    }),
  );
  expect(screen.getByText("再試行した本文")).toBeTruthy();
  expect(screen.queryByText("取り消した本文")).toBeNull();
});

it("長い行と変更者名を省略表示し、矢印キーで行を選び直す", async () => {
  const longLine = "A".repeat(3000) + "省略される本文";
  const longAuthor = "B".repeat(300) + "省略される著者名";
  const longSubject = "C".repeat(300) + "省略される件名";
  const invoke = vi.fn(async () => ({
    kind: "authors",
    tip,
    first: 1,
    total: 2,
    changed: false,
    rows: [
      {
        text: longLine,
        origin: { ...origin, author: longAuthor, subject: longSubject },
      },
      { text: "次の行の本文", origin },
    ],
  }));
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source={longLine + "\n次の行の本文"}
      line={1}
      close={vi.fn()}
    />,
  );

  const first = await screen.findByRole("button", {
    name: /^1行目 B/,
    pressed: true,
  });
  expect(screen.getByText(/^A+…$/u)).toBeTruthy();
  expect(screen.getByRole("heading", { name: /^C+…$/u })).toBeTruthy();
  expect(screen.getByRole("dialog").textContent).not.toMatch(
    /省略される(?:本文|著者名|件名)/u,
  );
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(
    screen.getByRole("button", { name: "2行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
  expect(screen.getByText("既定値を更新")).toBeTruthy();
});

it.each([
  ["missing", "この版にファイルがありません。"],
  ["empty", "この版のファイルに表示する行がありません。"],
  [
    "unsupported",
    "この版のファイル形式またはサイズでは、行の履歴を表示できません。",
  ],
])("%s の結果を表示し、行が取得できた扱いにしない", async (kind, message) => {
  const invoke = vi.fn().mockResolvedValue({ kind });
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source="current"
      line={1}
      close={vi.fn()}
    />,
  );

  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

it("末尾改行の後ろから開いたときはコミット済み本文の先頭へ移動できる", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ kind: "range" })
    .mockResolvedValueOnce({
      kind: "authors",
      tip,
      first: 1,
      total: 1,
      changed: false,
      rows: [{ text: "本文", origin }],
    });
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source={"本文\n"}
      line={2}
      close={vi.fn()}
    />,
  );

  expect((await screen.findByRole("alert")).textContent).toBe(
    "指定した行はコミット済みの本文にありません。",
  );
  fireEvent.click(screen.getByRole("button", { name: "先頭を表示" }));
  expect(invoke).toHaveBeenNthCalledWith(
    2,
    "gitLineAuthors",
    "review",
    "config.txt",
    { tip: null, source: "本文\n", line: 1 },
    expect.any(String),
  );
  expect(
    await screen.findByRole("button", { name: "1行目 Mika", pressed: true }),
  ).toBe(document.activeElement);
});

it("以前の版を読み込めなくても表示中の版が残り、失敗した版だけを再試行できる", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "authors",
      tip,
      first: 1,
      total: 1,
      changed: false,
      rows: [{ text: "表示中の本文", origin }],
    })
    .mockRejectedValueOnce(new Error("Git unavailable"))
    .mockResolvedValueOnce({
      kind: "authors",
      tip: origin.commit,
      first: 1,
      total: 7,
      changed: false,
      rows: Array.from({ length: 7 }, (_, index) => ({
        text: `以前の本文 ${index + 1}`,
        origin,
      })),
    });
  vi.stubGlobal("grove", { invoke });
  render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source="表示中の本文"
      line={1}
      close={vi.fn()}
    />,
  );

  fireEvent.click(
    await screen.findByRole("button", { name: "変更時の版を開く" }),
  );
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /行の履歴を読み込めませんでした/,
  );
  expect(screen.getByText(`${origin.path} @ ${origin.commit}`)).toBeTruthy();
  expect(screen.getByText("表示中の本文")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  expect(invoke).toHaveBeenNthCalledWith(
    3,
    "gitLineAuthors",
    "review",
    origin.path,
    { tip: origin.commit, source: null, line: 7 },
    expect.any(String),
  );
  expect(await screen.findByText("以前の本文 7")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("読み込み中にダイアログを閉じると、その要求を取り消す", () => {
  const pending = deferred<unknown>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  const close = vi.fn(() => dialog.unmount());
  const dialog = render(
    <GitLineAuthors
      session="review"
      path="config.txt"
      source="current"
      line={1}
      close={close}
    />,
  );

  const request = invoke.mock.calls[0][4];
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(close).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryCancel",
    "review",
    request,
  );
});

it.each([
  { currentPathUnsupported: true, previousPathUnsupported: false },
  { currentPathUnsupported: false, previousPathUnsupported: true },
])(
  "読めない旧パスの版への操作だけを無効にし、著者とコミットの差分を表示する ($currentPathUnsupported, $previousPathUnsupported)",
  async ({ currentPathUnsupported, previousPathUnsupported }) => {
    const invoke = vi.fn(async (method: string) => {
      if (method === "gitLineAuthorChanges")
        return {
          kind: "comparison",
          before: "d".repeat(40),
          after: origin.commit,
          files: [],
          root: false,
          parentCount: 1,
        };
      if (method === "gitCommitHistoryCancel") return;
      return {
        kind: "authors",
        tip,
        first: 1,
        total: 1,
        changed: false,
        rows: [
          {
            text: "本文",
            origin: {
              ...origin,
              ...(currentPathUnsupported
                ? { path: "old/file\\377.txt", unsupportedPath: true }
                : {}),
              previous: {
                commit: "c".repeat(40),
                path: "previous/file.txt",
                ...(previousPathUnsupported
                  ? { path: "previous/file\\377.txt", unsupportedPath: true }
                  : {}),
              },
            },
          },
        ],
      };
    });
    vi.stubGlobal("grove", { invoke });
    render(
      <GitLineAuthors
        session="review"
        path="config.txt"
        source="本文"
        line={1}
        close={vi.fn()}
      />,
    );

    await screen.findByRole("button", { name: "1行目 Mika", pressed: true });
    expect(screen.getByText(/旧パスを UTF-8 として読み取れない/)).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "変更時の版を開く",
      }).disabled,
    ).toBe(currentPathUnsupported);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "直前の版を開く" })
        .disabled,
    ).toBe(previousPathUnsupported);
    fireEvent.click(
      screen.getByRole("button", { name: "コミットの差分を開く" }),
    );
    const filter = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "ファイルまたはフォルダー",
    });
    expect(filter.value).toBe(currentPathUnsupported ? "" : origin.path);
    expect(invoke).toHaveBeenCalledWith(
      "gitLineAuthorChanges",
      "review",
      origin.commit,
      "c".repeat(40),
      expect.any(String),
    );
  },
);
