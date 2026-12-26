// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
