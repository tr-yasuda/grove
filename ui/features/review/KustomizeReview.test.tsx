// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { KustomizeResult } from "../../../src/modules/kustomize/contract.ts";
import { deferred } from "../../../test/deferred.ts";
import { KustomizeReview } from "./KustomizeReview.tsx";

const base = "a".repeat(40);
const dialogName = "Kustomize の差分";

beforeEach(() => {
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

it("比較中に閉じると同じ要求を中止し、再表示した画面に遅れた差分を書き戻さない", async () => {
  const first = deferred<KustomizeResult>();
  const second = deferred<KustomizeResult>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => second.promise);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <KustomizeReview
      session="review"
      base={base}
      current="deploy/Kustomization"
    />,
  );
  const opener = screen.getByRole("button", { name: dialogName });
  await user.click(opener);
  const dialog = within(screen.getByRole("dialog", { name: dialogName }));
  expect(
    dialog.getByRole<HTMLInputElement>("textbox", { name: "Overlay" }).value,
  ).toBe("deploy");
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  expect(dialog.getByRole("status").textContent).toBe("マニフェストを比較中…");
  const request = invoke.mock.calls[0][3];
  expect(invoke).toHaveBeenNthCalledWith(
    1,
    "compareKustomize",
    "review",
    { base, root: ".", overlay: "deploy" },
    request,
  );
  await user.click(
    dialog.getByText("閉じる", { selector: "button", exact: true }),
  );
  expect(invoke).toHaveBeenNthCalledWith(
    2,
    "cancelKustomize",
    "review",
    request,
  );
  await user.click(opener);
  const reopened = within(screen.getByRole("dialog", { name: dialogName }));
  await user.click(reopened.getByRole("button", { name: "比較する" }));
  await act(() => first.resolve({ kind: "missing" }));
  expect(reopened.queryByRole("alert")).toBeNull();
  await act(() => second.resolve({ kind: "compared", changes: [] }));
  expect(reopened.getByRole("status").textContent).toBe(
    "マニフェストに差分はありません。",
  );
});

it.each([
  [{ kind: "comparisonUnavailable" }, "比較処理を完了できませんでした"],
  [{ kind: "comparisonTimedOut" }, "比較が時間内に終わりませんでした"],

  [{ kind: "comparisonLimit" }, "差分の件数または出力サイズが上限を超えました"],
  [{ kind: "unavailable" }, "隔離環境を起動できません"],
  [{ kind: "cancelled" }, "比較を中止しました"],
  [{ kind: "busy" }, "前の比較が終了してから"],
  [{ kind: "input", side: "worktree" }, "作業ツリーの指定範囲を読み込めません"],
  [
    { kind: "failed", side: "base" },
    "比較元のマニフェストを生成・比較できません",
  ],
  [
    { kind: "limited", side: "worktree" },
    "作業ツリーの生成時間または出力が上限を超えました",
  ],
  [{ kind: "missing" }, "Kustomization が見つかりません"],
])("失敗時に版と対応する理由を表示する (%#)", async (result, message) => {
  const invoke = vi.fn().mockResolvedValue(result);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<KustomizeReview session="review" base={base} current="README.md" />);
  await user.click(screen.getByRole("button", { name: dialogName }));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Overlay" }).value,
  ).toBe(".");
  await user.click(screen.getByRole("button", { name: "比較する" }));
  expect((await screen.findByRole("alert")).textContent).toContain(message);
});

it("デスクトップの拒否に含まれる値をエラーメッセージに載せない", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockRejectedValue(new Error("sensitive generated value")),
  });
  const user = userEvent.setup();
  render(<KustomizeReview session="review" base={base} />);
  await user.click(screen.getByRole("button", { name: dialogName }));
  await user.click(screen.getByRole("button", { name: "比較する" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "作業ツリーの指定範囲を読み込めません",
  );
});

it("名前空間が同じリソースの追加と削除を別々に表示する", async () => {
  const invoke = vi.fn().mockResolvedValue({
    kind: "compared",
    changes: [
      {
        apiVersion: "v1",
        kind: "Service",
        namespace: "prod",
        name: "public",
        status: "added",
        fields: [],
      },
      {
        apiVersion: "v1",
        kind: "Service",
        namespace: "prod",
        name: "internal",
        status: "removed",
        fields: [],
      },
      {
        apiVersion: "apps/v1",
        kind: "Deployment",
        namespace: "",
        name: "app",
        status: "changed",
        fields: ["/spec/replicas"],
      },
    ],
  } satisfies KustomizeResult);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<KustomizeReview session="review" base={base} />);
  await user.click(screen.getByRole("button", { name: dialogName }));
  const dialog = within(screen.getByRole("dialog", { name: dialogName }));
  await user.clear(dialog.getByRole("textbox", { name: "プロジェクトの範囲" }));
  await user.type(
    dialog.getByRole("textbox", { name: "プロジェクトの範囲" }),
    "deploy",
  );
  await user.clear(dialog.getByRole("textbox", { name: "Overlay" }));
  await user.type(
    dialog.getByRole("textbox", { name: "Overlay" }),
    "overlays/production",
  );
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  const list = await dialog.findByRole("region", { name: "リソースの差分" });
  expect(
    within(list).getByText("Service prod/public").closest("li")?.textContent,
  ).toContain("追加");
  expect(
    within(list).getByText("Service prod/internal").closest("li")?.textContent,
  ).toContain("削除");
  expect(
    within(list).getByText("Deployment app").closest("li")?.textContent,
  ).toContain("/spec/replicas");
});
