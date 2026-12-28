// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GitRevisionComparison } from "./GitRevisionComparison.tsx";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

it("履歴から選んだコミットを親と比較し、取り込み確認を閉じると承認を破棄する", async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  const session = "current-session";
  const startingPoint = "a".repeat(40);
  const parent = "b".repeat(40);
  const selected = "c".repeat(40);
  const comparison = { before: parent, after: selected, files: [] };
  const invoke = vi.fn(async (method: string) => {
    switch (method) {
      case "gitRevisionRefs":
      case "gitCommitHistoryRefs":
        return ["refs/heads/main"];
      case "gitCommitHistory":
        return {
          tip: selected,
          commits: [
            { id: selected, subject: "料金を更新", author: "A", date: "" },
          ],
          shallow: false,
          limited: false,
        };
      case "gitCommitHistoryChanges":
        return {
          ...comparison,
          kind: "comparison",
          root: false,
          parentCount: 1,
        };
      case "gitCommitHistoryCancel":
      case "cancelCherryPick":
        return;
      case "previewCherryPick":
        return {
          status: "ready",
          base: startingPoint,
          subject: "料金を更新",
          comparison,
        };
      default:
        throw Error(`予期しない要求 ${method}`);
    }
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <GitRevisionComparison
      session={session}
      sessionName="料金の作業"
      base={startingPoint}
      repository="/repo"
      close={vi.fn()}
      openSession={vi.fn()}
      openRecovery={vi.fn()}
    />,
  );
  const target = screen.getByRole("combobox", { name: "比較先" });
  await within(target).findByRole("option", { name: "main" });
  fireEvent.change(target, { target: { value: "refs/heads/main" } });
  fireEvent.click(screen.getByRole("button", { name: "コミット履歴" }));
  const history = within(
    await screen.findByRole("dialog", { name: "コミット履歴" }),
  );
  fireEvent.click(await history.findByRole("button", { name: /料金を更新/ }));
  fireEvent.click(
    await history.findByRole("button", { name: "取り込み用に親と比較する" }),
  );

  expect(screen.queryByRole("dialog", { name: "コミット履歴" })).toBeNull();
  expect(
    screen.getByRole<HTMLInputElement>("textbox", {
      name: "比較先のコミット ID",
    }).value,
  ).toBe(selected);
  const prepare = await screen.findByRole("button", {
    name: "新規セッションに取り込む",
  });
  expect(screen.getByText(parent)).toBeTruthy();
  expect(screen.getByText(selected)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "previewCherryPick",
    session,
    selected,
    expect.any(String),
  );
  const token = invoke.mock.calls
    .find(([method]) => method === "previewCherryPick")
    ?.at(3);

  fireEvent.click(prepare);
  expect(screen.getByText("料金を更新")).toBeTruthy();
  expect(screen.getByText(selected)).toBeTruthy();
  expect(screen.getByText(startingPoint)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "比較に戻る" }));

  expect(invoke).toHaveBeenCalledWith("cancelCherryPick", session, token);
  expect(
    invoke.mock.calls.some(([method]) => method === "applyCherryPick"),
  ).toBe(false);
  expect(
    screen.queryByRole("button", { name: "新規セッションに取り込む" }),
  ).toBeNull();
  expect(screen.getByText(selected)).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "親と比較する" }),
  );
});
