// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { PartialChanges } from "./PartialChanges.tsx";
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterEach(() => {
  cleanup();
  localStorage.removeItem("grove.locale");
  vi.unstubAllGlobals();
});
it("表示中の変更箇所だけを確定し、キャンセル時は作業先を変更しない", async () => {
  const user = userEvent.setup();
  const refresh = vi.fn();
  const invoke = vi.fn(async (method: string) =>
    method === "partialPreview"
      ? { token: "snapshot", hunks: [{ patch: "first" }, { patch: "second" }] }
      : method === "partialPaths"
        ? ["main.ts"]
        : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  render(
    <PartialChanges
      session="A"
      target="tree"
      path="main.ts"
      refresh={refresh}
    />,
  );
  const button = (name: string) => screen.getByRole("button", { name });
  const trigger = button("部分操作");
  await user.click(trigger);
  await screen.findByText("first");
  await user.click(button("次へ"));
  expect(screen.getByText("second")).toBeDefined();
  await user.click(button("ここを破棄"));
  await user.click(button("キャンセル"));
  expect(invoke).toHaveBeenCalledTimes(3);
  await user.click(button("ここをステージ"));
  await user.click(button("確定"));
  expect(invoke).toHaveBeenLastCalledWith(
    "partialApply",
    "A",
    "main.ts",
    "tree",
    "snapshot",
    1,
    "stage",
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(document.activeElement).toBe(trigger);
});
it.for([
  {
    locale: "ja",
    hunks: "部分操作",
    undo: "元に戻す",
    confirm: "確定",
    check:
      "元に戻せたか確認できません。閉じて「変更を再読み込み」を押し、ステージ済みの差分と対象ファイルを確認してください。",
    retry:
      "原因を解消し、HEAD、対象ファイル、ステージに別の変更がないことを確認できた場合に限り、「部分操作」を開き直して同じ操作を再試行してください。",
  },
  {
    locale: "en",
    hunks: "Hunks",
    undo: "Undo",
    confirm: "Confirm",
    check:
      "Couldn't verify the Undo result. Close this dialog, use Refresh changes, and check the staged changes and the file.",
    retry:
      "Retry the same operation in Hunks only after resolving the error and confirming that HEAD, the file, and the index have no other changes.",
  },
])(
  "$locale の画面で差分一覧が空でも Undo でき、失敗の詳細と安全に再試行できる条件を示す",
  async (labels) => {
    localStorage.setItem("grove.locale", labels.locale);
    vi.resetModules();
    const { PartialChanges: LocalizedPartialChanges } =
      await import("./PartialChanges.tsx");
    const user = userEvent.setup();
    const refresh = vi.fn();
    const reason = "対象のファイルかステージが変わりました。";
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        action: "discard",
        key: "record",
        path: "gone.ts",
      })
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(Error(reason));
    vi.stubGlobal("grove", { invoke });
    render(
      <LocalizedPartialChanges session="A" target="tree" refresh={refresh} />,
    );
    await user.click(screen.getByRole("button", { name: labels.hunks }));
    await user.click(await screen.findByRole("button", { name: labels.undo }));
    expect(invoke).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: labels.confirm }));
    expect(invoke).toHaveBeenLastCalledWith("partialUndo", "A", "record");
    const alert = await screen.findByRole("alert");
    for (const message of [labels.check, reason, labels.retry])
      expect(alert.textContent).toContain(message);
    expect(screen.queryByRole("button", { name: labels.undo })).toBeNull();
    expect(screen.queryByRole("button", { name: labels.confirm })).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  },
);

it.for([
  {
    locale: "ja",
    hunks: "部分操作",
    undo: "元に戻す",
    confirm: "確定",
    close: "閉じる",
    restored: "直前の操作を元に戻しましたが、復旧記録を削除できませんでした。",
    check:
      "閉じて「変更を再読み込み」を押し、ステージ済みの差分と対象ファイルを確認してください。",
    retry:
      "「部分操作」を開き直し、同じ操作が表示されていれば「元に戻す」を選んでください。",
  },
  {
    locale: "en",
    hunks: "Hunks",
    undo: "Undo",
    confirm: "Confirm",
    close: "Close",
    restored:
      "Grove undid the previous hunk operation but couldn't remove the undo record.",
    check:
      "Close this dialog, use Refresh changes, and check the staged changes and the file.",
    retry:
      "Reopen Hunks and choose Undo if the same operation is still listed.",
  },
])(
  "$locale の画面で復元済みであることと復旧記録の削除を再試行する手順を示す",
  async (labels) => {
    localStorage.setItem("grove.locale", labels.locale);
    vi.resetModules();
    const { PartialChanges: LocalizedPartialChanges } =
      await import("./PartialChanges.tsx");
    const user = userEvent.setup();
    const refresh = vi.fn();
    const undo = vi
      .fn()
      .mockResolvedValueOnce({ status: "recovery-pending" })
      .mockResolvedValueOnce(undefined);
    const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
      if (method === "partialUndo") return undo(...args);
      if (method === "partialLast")
        return { action: "stage", key: "record", path: "a.txt" };
      if (method === "partialPaths") return ["a.txt", "b.txt"];
      if (method === "partialPreview")
        return { token: "snapshot", hunks: [{ patch: "change" }] };
      throw Error(`Unexpected call ${method}`);
    });
    vi.stubGlobal("grove", { invoke });
    render(
      <LocalizedPartialChanges session="A" target="tree" refresh={refresh} />,
    );
    const button = (name: string) => screen.getByRole("button", { name });

    await user.click(button(labels.hunks));
    await screen.findByText("change");
    await user.click(await screen.findByRole("button", { name: labels.undo }));
    await user.click(button(labels.confirm));

    const alert = await screen.findByRole("alert");
    for (const message of [labels.restored, labels.check, labels.retry])
      expect(alert.textContent).toContain(message);
    expect(screen.queryByRole("button", { name: labels.undo })).toBeNull();
    expect(screen.queryByRole("button", { name: labels.confirm })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("change")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();

    await user.click(screen.getByText(labels.close, { selector: "button" }));
    await user.click(button(labels.hunks));
    await user.click(await screen.findByRole("button", { name: labels.undo }));
    await user.click(button(labels.confirm));
    expect(
      invoke.mock.calls.filter(([method]) => method === "partialUndo"),
    ).toEqual([
      ["partialUndo", "A", "record"],
      ["partialUndo", "A", "record"],
    ]);
    expect(
      invoke.mock.calls.filter(([method]) => method === "partialLast"),
    ).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
  },
);

it("レビュー一覧が空でもステージとの差分から対象を切り替えて選んだファイルだけを操作できる", async () => {
  const user = userEvent.setup();
  const invoke = vi.fn(
    async (method: string, _session: string, path: string) => {
      if (method === "partialPaths") return ["一.ts", "二.ts"];
      if (method === "partialPreview")
        return { token: path + "-token", hunks: [{ patch: path + "-patch" }] };
    },
  );
  vi.stubGlobal("grove", { invoke });
  render(<PartialChanges session="A" target="tree" refresh={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "部分操作" }));
  await screen.findByText("一.ts-patch");
  const selector = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "部分操作の対象ファイル",
  });
  await user.selectOptions(selector, "二.ts");
  await screen.findByText("二.ts-patch");
  await user.click(screen.getByRole("button", { name: "ここを破棄" }));
  expect(selector.disabled).toBe(true);
  await user.click(screen.getByRole("button", { name: "確定" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "partialApply",
    "A",
    "二.ts",
    "tree",
    "二.ts-token",
    0,
    "discard",
  );
});

it("部分操作では UTF-8 で読めないパスを表示だけにして通常ファイルを選ぶ", async () => {
  const user = userEvent.setup();
  const invoke = vi.fn(async (method: string) => {
    if (method === "partialPaths") return [{ escaped: "bad-\\xff" }, "main.ts"];
    if (method === "partialPreview") return { token: "t", hunks: [] };
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <PartialChanges session="A" target="tree" path="" refresh={vi.fn()} />,
  );
  await user.click(screen.getByRole("button", { name: "部分操作" }));
  expect(await screen.findByText("bad-\\xff")).toBeTruthy();
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "partialPreview",
      "A",
      "main.ts",
      "tree",
    ),
  );
});

it("一覧は現在のファイルを保持し、遅れて届いた古いプレビューでは確定できない", async () => {
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  const refresh = vi.fn();
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "partialPaths") return ["next.ts"];
    if (method === "partialLast")
      return { action: "stage", key: "previous", path: "previous.ts" };
    if (method === "partialPreview") {
      if (args[1] === "current.ts") return first.promise;
      if (args[1] === "next.ts")
        return {
          token: "next-token",
          hunks: [{ patch: "First change" }, { patch: "Second change" }],
        };
    }
    if (method === "partialApply") return second.promise;
    throw Error("Unexpected call " + method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <PartialChanges
      session="A"
      target="tree"
      path="current.ts"
      refresh={refresh}
    />,
  );
  await user.click(screen.getByRole("button", { name: "部分操作" }));
  const selection = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "部分操作の対象ファイル",
  });
  expect(selection.value).toBe("current.ts");
  expect(screen.getByText(/直前のステージ · previous.ts/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "ここをステージ" })).toBeNull();
  await user.selectOptions(selection, "next.ts");
  expect(await screen.findByText("First change")).toBeTruthy();
  await act(async () =>
    first.resolve({ token: "old-token", hunks: [{ patch: "Old change" }] }),
  );
  expect(screen.queryByText("Old change")).toBeNull();

  await user.click(screen.getByRole("button", { name: "次へ" }));
  await user.click(screen.getByRole("button", { name: "前へ" }));
  expect(screen.getByText("First change")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "ここをステージ" }));
  expect(
    screen.getByText(
      "元に戻せるのは最後の1回です。前回の復旧記録を置き換えます。",
    ),
  ).toBeTruthy();
  const confirm = screen.getByRole<HTMLButtonElement>("button", {
    name: "確定",
  });
  await user.click(confirm);
  expect(confirm.disabled).toBe(true);
  await user.click(screen.getAllByRole("button", { name: "閉じる" })[0]);
  expect(screen.getByRole("dialog")).toBeTruthy();
  await user.click(confirm);
  expect(
    invoke.mock.calls.filter(([method]) => method === "partialApply"),
  ).toEqual([
    ["partialApply", "A", "next.ts", "tree", "next-token", 0, "stage"],
  ]);
  await act(async () => second.resolve(undefined));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(refresh).toHaveBeenCalledOnce();
});

it.for([
  { method: "partialLast", message: "復旧記録の読み込みに失敗" },
  { method: "partialPaths", message: "対象一覧の読み込みに失敗" },
  { method: "partialPreview", message: "差分の読み込みに失敗" },
])("$messageしても未表示の変更は操作できない", async ({ method, message }) => {
  const invoke = vi.fn(async (key: string) => {
    if (key === method) throw Error(message);
    if (key === "partialPaths") return ["main.ts"];
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <PartialChanges
      session="A"
      target="tree"
      path="main.ts"
      refresh={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "部分操作" }));
  expect((await screen.findByRole("alert")).textContent).toContain(message);
  expect(screen.queryByRole("button", { name: "ここを破棄" })).toBeNull();
  expect(screen.queryByRole("button", { name: "確定" })).toBeNull();
});
