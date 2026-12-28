// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { CherryPickConfirmation } from "./CherryPickConfirmation.tsx";

const session = "current-session";
const token = "preview-token";
const newSession = { id: "new-session" };
const commit = "a".repeat(64);
const base = "b".repeat(64);
const confirm = "取り込みを確定する";

function showConfirmation(invoke: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("grove", { invoke });
  const back = vi.fn();
  const openSession = vi.fn();
  const openRecovery = vi.fn();
  render(
    <CherryPickConfirmation
      session={session}
      sessionName="現在の作業"
      commit={commit}
      subject="料金を更新"
      base={base}
      token={token}
      back={back}
      openSession={openSession}
      openRecovery={openRecovery}
    />,
  );
  return { back, openSession, openRecovery };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("確認に示したコミットを送信して、結果から新規セッションを開く", async () => {
  const outcome = deferred<{ status: "applied"; session: typeof newSession }>();
  const invoke = vi.fn(() => outcome.promise);
  const { openSession } = showConfirmation(invoke);
  const heading = screen.getByRole("heading", {
    name: "新規セッションへの取り込み",
  });
  expect(document.activeElement).toBe(heading);
  expect(screen.getByText("料金を更新")).toBeTruthy();
  expect(screen.getByText(commit)).toBeTruthy();
  expect(screen.getByText("現在の作業 · HEAD")).toBeTruthy();
  expect(screen.getByText(base)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: confirm }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "applyCherryPick",
    session,
    token,
  );
  expect(screen.getByText("コミットを取り込み中…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: confirm })).toBeNull();
  expect(screen.queryByRole("button", { name: "比較に戻る" })).toBeNull();

  await act(async () =>
    outcome.resolve({ status: "applied", session: newSession }),
  );
  expect(screen.getByText("コミットを取り込みました。")).toBeTruthy();
  expect(openSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "新規セッションを開く" }));
  expect(openSession).toHaveBeenCalledExactlyOnceWith(newSession.id);
});

it.each([
  ["base-changed", /セッションの HEAD が変わりました/],
  ["replacements", /Git の置換参照があるため取り込めません/],
] as const)(
  "開始できなかった場合は理由を表示して比較へ戻れる（%s）",
  async (status, message) => {
    const { back, openSession } = showConfirmation(
      vi.fn().mockResolvedValue({ status }),
    );
    fireEvent.click(screen.getByRole("button", { name: confirm }));
    expect((await screen.findByRole("alert")).textContent).toMatch(message);
    expect(screen.queryByRole("button", { name: confirm })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "新規セッションを開く" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "比較に戻る" }));
    expect(back).toHaveBeenCalledOnce();
    expect(openSession).not.toHaveBeenCalled();
  },
);

it.each([
  ["conflict", /競合が発生しました/],
  ["stopped", /取り込みが停止しました/],
] as const)(
  "途中で止まった場合は新規セッションを開いて状態を調べられる（%s）",
  async (status, message) => {
    const { openSession } = showConfirmation(
      vi.fn().mockResolvedValue({ status, session: newSession }),
    );
    fireEvent.click(screen.getByRole("button", { name: confirm }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole("button", { name: confirm })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "新規セッションを開く" }),
    );
    expect(openSession).toHaveBeenCalledExactlyOnceWith(newSession.id);
  },
);

it("応答を受け取れなければ取り込みを再送せず復旧画面を開ける", async () => {
  const { openRecovery, openSession } = showConfirmation(
    vi.fn().mockRejectedValue(Error("応答が失われた")),
  );
  fireEvent.click(screen.getByRole("button", { name: confirm }));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /取り込みを完了できませんでした/,
  );
  expect(screen.queryByRole("button", { name: confirm })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "作成が中断されたセッションを確認" }),
  );
  expect(openRecovery).toHaveBeenCalledOnce();
  expect(openSession).not.toHaveBeenCalled();
});
