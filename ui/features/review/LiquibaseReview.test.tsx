// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiquibaseResult } from "../../../src/modules/liquibase/contract.ts";
import { deferred } from "../../../test/deferred.ts";
import { LiquibaseReview } from "./LiquibaseReview.tsx";

const base = "c".repeat(40);
const path = "db/root.xml";
const title = "Liquibase の差分";
const location = { path, line: 2, version: "a".repeat(64) };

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

async function openReview(invoke: ReturnType<typeof vi.fn>, current = path) {
  vi.stubGlobal("grove", { invoke });
  const openLocation = vi.fn();
  const user = userEvent.setup();
  const view = render(
    <LiquibaseReview
      session="review"
      base={base}
      current={current}
      openLocation={openLocation}
    />,
  );
  const opener = screen.getByRole("button", { name: title });
  await user.click(opener);
  return {
    user,
    openLocation,
    opener,
    view,
    dialog: within(screen.getByRole("dialog", { name: title })),
  };
}

const found: LiquibaseResult = {
  kind: "compared",
  complete: true,
  preconditionsChanged: false,
  changes: [
    {
      id: "one",
      author: "sam",
      logicalPath: path,
      status: "changed",
      before: location,
      after: location,
    },
  ],
  issues: [],
};

it("閉じた比較を中止し、再表示後の画面に古い応答を表示しない", async () => {
  const first = deferred<LiquibaseResult>();
  const second = deferred<LiquibaseResult>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(undefined)
    .mockReturnValueOnce(second.promise);
  const { user, dialog, opener } = await openReview(invoke);
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  expect(dialog.getByRole("status").textContent).toBe("changelog を比較中…");
  const request = invoke.mock.calls[0][3];
  expect(invoke).toHaveBeenNthCalledWith(
    1,
    "compareLiquibase",
    "review",
    { base, changelog: path, searchRoot: "." },
    request,
  );
  await user.click(
    dialog.getByText("閉じる", { selector: "button", exact: true }),
  );
  expect(invoke).toHaveBeenNthCalledWith(
    2,
    "cancelLiquibase",
    "review",
    request,
  );
  await user.click(opener);
  const reopened = within(screen.getByRole("dialog", { name: title }));
  await user.click(reopened.getByRole("button", { name: "比較する" }));
  await act(() => first.resolve({ kind: "unavailable" }));
  expect(reopened.queryByRole("alert")).toBeNull();
  await act(() =>
    second.resolve({
      kind: "compared",
      complete: true,
      preconditionsChanged: false,
      changes: [],
      issues: [],
    }),
  );
  expect(reopened.getByRole("status").textContent).toContain(
    "差分はありません",
  );
});

it("不完全な比較で参照の診断を表示し、変更なしと表示しない", async () => {
  const invoke = vi.fn().mockResolvedValue({
    kind: "compared",
    complete: false,
    preconditionsChanged: false,
    changes: [],
    issues: [
      { kind: "includeAll", side: "base", path },
      {
        kind: "duplicate",
        side: "worktree",
        path,
        line: 2,
        referenced: "db/defs.yaml",
        identity: { id: "one", author: "sam", logicalPath: "legacy.xml" },
      },
    ],
  });
  const { user, dialog } = await openReview(invoke, "README.md");
  const changelog = dialog.getByRole<HTMLInputElement>("textbox", {
    name: "ルート changelog",
  });
  expect(changelog.value).toBe("");
  await user.type(changelog, "README.md");
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  expect(dialog.getByRole("alert").textContent).toContain("XML または YAML");
  expect(invoke).not.toHaveBeenCalled();
  await user.clear(changelog);
  await user.type(changelog, path);
  const searchRoot = dialog.getByRole("textbox", {
    name: "検索ディレクトリー",
  });
  await user.clear(searchRoot);
  await user.type(searchRoot, "db");
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  expect(dialog.getByRole("alert").textContent).toContain(
    "全体の変更と順序は確定できません",
  );
  expect(dialog.getByText(/比較元 db\/root\.xml/)).toBeTruthy();
  expect(
    dialog.getByText(/作業ツリー db\/root\.xml:2 → db\/defs\.yaml/),
  ).toBeTruthy();
  expect(dialog.getByText("legacy.xml::one::sam")).toBeTruthy();
  expect(dialog.queryByText(/差分はありません/)).toBeNull();
});

it("比較元の宣言は固定版から取得し、作業ツリーへは比較時の版を添えて移動する", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(found)
    .mockResolvedValueOnce({ before: "<root>\n<changeSet/>\n</root>" });
  const { user, dialog, openLocation } = await openReview(invoke);
  openLocation.mockResolvedValue(true);
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  const before = dialog.getByRole("button", { name: `比較元 ${path}:2` });
  await user.click(before);
  expect(invoke).toHaveBeenLastCalledWith(
    "gitRevisionFile",
    "review",
    base,
    base,
    path,
    null,
  );
  expect(dialog.getByText("2 <changeSet/>").tagName).toBe("MARK");
  await user.click(dialog.getByRole("button", { name: "差分に戻る" }));
  expect(document.activeElement).toBe(before);
  await user.click(
    dialog.getByRole("button", { name: `作業ツリー ${path}:2` }),
  );
  expect(openLocation).toHaveBeenCalledWith(
    { session: "review", ...location },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
});

it("宣言の再読込失敗と比較操作の拒否を表示し、IPC の拒否本文を出さない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(found)
    .mockResolvedValueOnce({ before: "one line" })
    .mockRejectedValueOnce(Error("unexpected value"));
  const { user, dialog, openLocation } = await openReview(invoke);
  openLocation.mockRejectedValue(Error("unexpected value"));
  const compare = dialog.getByRole("button", { name: "比較する" });
  await user.click(compare);
  await user.click(dialog.getByRole("button", { name: `比較元 ${path}:2` }));
  expect(dialog.getByRole("alert").textContent).toContain(
    "宣言を開けませんでした",
  );
  await user.click(
    dialog.getByRole("button", { name: `作業ツリー ${path}:2` }),
  );
  expect(dialog.getByRole("alert").textContent).toContain(
    "宣言を開けませんでした",
  );
  await user.click(compare);
  expect(dialog.getByRole("alert").textContent).toContain(
    "比較を開始できません",
  );
  expect(dialog.queryByText("unexpected value")).toBeNull();
});

it("入力変更後に旧比較元の宣言が届いても現在の画面に表示しない", async () => {
  const pendingSource = deferred<{ before: string }>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(found)
    .mockReturnValueOnce(pendingSource.promise);
  const { user, dialog } = await openReview(invoke);
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  await user.click(dialog.getByRole("button", { name: `比較元 ${path}:2` }));
  await user.type(
    dialog.getByRole("textbox", { name: "検索ディレクトリー" }),
    "changed",
  );
  await act(() => pendingSource.resolve({ before: "root\nOld declaration" }));
  expect(dialog.queryByText(/Old declaration/)).toBeNull();
  expect(dialog.queryByRole("region", { name: "比較元の宣言" })).toBeNull();
});

it("前提条件だけが変わっても変更なしの結果を表示しない", async () => {
  const invoke = vi.fn().mockResolvedValue({
    kind: "compared",
    complete: true,
    preconditionsChanged: true,
    changes: [],
    issues: [],
  });
  const { user, dialog } = await openReview(invoke);
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  expect(dialog.getByRole("status").textContent).toContain(
    "changelog 全体の前提条件が変わりました",
  );
  expect(dialog.queryByText(/差分はありません/)).toBeNull();
});
