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
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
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
  const invoke = vi.fn(async (method: string) => {
    switch (method) {
      case "gitRevisionRefs":
      case "gitCommitHistoryRefs":
        return ["refs/heads/main"];
      case "gitCommitHistory":
        return {
          tip: selected,
          commits: [
            {
              id: selected,
              subject: "料金を更新",
              author: "A",
              authorEmail: "a@example.org",
              date: "",
            },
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
        return ready;
      default:
        throw Error(`予期しない要求 ${method}`);
    }
  });
  renderComparison(invoke);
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
  expect(screen.getByText(base)).toBeTruthy();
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

const session = "rates-session";
const base = "a".repeat(40);
const parent = "b".repeat(40);
const selected = "c".repeat(40);
const incoming = "refs/heads/incoming";
const comparison = { before: parent, after: selected, files: [] };
const ready = {
  status: "ready",
  base,
  subject: "料金を更新",
  comparison,
} as const;

type Invoke = (method: string, ...args: unknown[]) => Promise<unknown>;

function comparisonInvoke() {
  return vi.fn<Invoke>(async (method) => {
    if (method !== "cancelCherryPick") throw Error(`予期しない要求 ${method}`);
  });
}

function renderComparison(invoke: Invoke) {
  const openSession = vi.fn();
  vi.stubGlobal("grove", { invoke });
  const view = render(
    <GitRevisionComparison
      session={session}
      sessionName="料金の作業"
      base={base}
      repository="/repo"
      close={vi.fn()}
      openSession={openSession}
      openRecovery={vi.fn()}
    />,
  );
  return { ...view, openSession };
}

async function selectIncoming() {
  const target = screen.getByRole("combobox", { name: "比較先" });
  await within(target).findByRole("option", { name: "incoming" });
  fireEvent.change(target, { target: { value: incoming } });
}

const parentButton = () => screen.getByRole("button", { name: "親と比較する" });
const importButtonName = "新規セッションに取り込む";
const confirmButton = () =>
  screen.getByRole("button", { name: "取り込みを確定する" });

it("親との差分を取得できなければ取り込めず、比較元を選び直せる", async () => {
  const invoke = comparisonInvoke()
    .mockResolvedValueOnce([incoming])
    .mockRejectedValueOnce(Error("parent unavailable"))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ status: "replacements" })
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ ...comparison, before: base });
  renderComparison(invoke);
  await selectIncoming();

  fireEvent.click(parentButton());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "親との差分を読み込めませんでした",
  );
  expect(screen.queryByRole("button", { name: importButtonName })).toBeNull();

  const user = userEvent.setup();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "比較先" }),
    "oid",
  );
  const targetId = screen.getByRole("textbox", { name: "比較先のコミット ID" });
  await user.type(targetId, selected);
  await user.keyboard("{Enter}");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Git の置換参照があるため取り込めません",
  );
  expect(invoke).toHaveBeenCalledWith(
    "previewCherryPick",
    session,
    selected,
    expect.any(String),
  );
  expect(screen.queryByRole("button", { name: importButtonName })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "比較元を選ぶ" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("combobox", { name: "比較元" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "比較する" }));
  expect(await screen.findByText(selected)).toBeTruthy();
  expect(screen.getByText(base)).toBeTruthy();
  expect(screen.queryByRole("button", { name: importButtonName })).toBeNull();
});

it("取り込みの開始点が変わったら承認をやり直し、新しい開始点で確定できる", async () => {
  const movedBase = "d".repeat(40);
  const imported = { status: "applied", session: { id: "new-rates-session" } };
  const invoke = comparisonInvoke()
    .mockResolvedValueOnce([incoming])
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ status: "base-changed" })
    .mockRejectedValueOnce(Error("cancel unavailable"))
    .mockResolvedValueOnce({ ...ready, base: movedBase })
    .mockResolvedValueOnce(imported);
  const { openSession } = renderComparison(invoke);
  await selectIncoming();
  fireEvent.click(parentButton());
  fireEvent.click(
    await screen.findByRole("button", { name: importButtonName }),
  );
  expect(screen.getByText(base)).toBeTruthy();
  fireEvent.click(confirmButton());

  expect((await screen.findByRole("alert")).textContent).toContain(
    "セッションの HEAD が変わりました",
  );
  expect(
    screen.queryByRole("button", { name: "新規セッションを開く" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "比較に戻る" }));
  expect(screen.queryByRole("button", { name: importButtonName })).toBeNull();

  fireEvent.click(parentButton());
  fireEvent.click(
    await screen.findByRole("button", { name: importButtonName }),
  );
  expect(screen.getByText(movedBase)).toBeTruthy();
  fireEvent.click(confirmButton());
  expect(await screen.findByText("コミットを取り込みました。")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "新規セッションを開く" }));

  const [firstPreview, secondPreview] = invoke.mock.calls
    .filter(([method]) => method === "previewCherryPick")
    .map((call) => call.at(3));
  expect(firstPreview).not.toBe(secondPreview);
  expect(
    invoke.mock.calls.filter(([method]) => method === "applyCherryPick"),
  ).toEqual([
    ["applyCherryPick", session, firstPreview],
    ["applyCherryPick", session, secondPreview],
  ]);
  expect(openSession).toHaveBeenCalledExactlyOnceWith("new-rates-session");
});

it("親比較の応答前に閉じると同じトークンで取り消しを要求し、通信失敗後も別の比較を開ける", async () => {
  const delayed = deferred<typeof ready>();
  const previousInvoke = comparisonInvoke()
    .mockResolvedValueOnce([incoming])
    .mockReturnValueOnce(delayed.promise)
    .mockRejectedValueOnce(Error("cancel unavailable"));
  const previous = renderComparison(previousInvoke);
  await selectIncoming();
  fireEvent.click(parentButton());
  expect(screen.getByText("コミットを比較中…")).toBeTruthy();
  const token = previousInvoke.mock.calls
    .find(([method]) => method === "previewCherryPick")
    ?.at(3);
  expect(token).toEqual(expect.any(String));
  previous.unmount();
  expect(previousInvoke).toHaveBeenCalledWith(
    "cancelCherryPick",
    session,
    token,
  );

  const nextInvoke = comparisonInvoke()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ before: base, after: base, files: [] });
  renderComparison(nextInvoke);
  fireEvent.click(screen.getByRole("button", { name: "比較する" }));
  await screen.findByText("コミット間に差分はありません。");
  await act(async () => delayed.resolve(ready));

  expect(screen.queryByText(selected)).toBeNull();
  expect(screen.queryByRole("button", { name: importButtonName })).toBeNull();
  expect(nextInvoke).toHaveBeenCalledWith(
    "gitRevisionComparison",
    session,
    base,
    "HEAD",
  );
});
