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
it("差分一覧が空でも直前の破棄を明示的に復旧でき、失敗後は古い確認を再利用しない", async () => {
  const user = userEvent.setup();
  const refresh = vi.fn();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      action: "discard",
      key: "record",
      path: "gone.ts",
    })
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(Error("stale"));
  vi.stubGlobal("grove", { invoke });
  render(<PartialChanges session="A" target="tree" refresh={refresh} />);
  await user.click(screen.getByRole("button", { name: "部分操作" }));
  await user.click(await screen.findByRole("button", { name: "元に戻す" }));
  expect(invoke).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole("button", { name: "確定" }));
  expect(invoke).toHaveBeenLastCalledWith("partialUndo", "A", "record");
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "確定" })).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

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
