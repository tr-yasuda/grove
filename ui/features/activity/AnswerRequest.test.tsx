// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { Activity, type Detail } from "./Activity.tsx";
import { ActivityLog } from "./ActivityLog.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

function waitingFor(request: Detail["asks"][number]) {
  return (
    <Activity
      session={{
        id: "session",
        repo: "repo",
        name: "test",
        cwd: "workspace",
        base: "base",
        state: "waiting",
        archived: 0,
      }}
      detail={{ events: [], asks: [request], notes: [], points: [] }}
      rev="target"
      page={vi.fn()}
      open={vi.fn()}
    />
  );
}

function pauseAnswer() {
  let failAnswer!: (reason: Error) => void;
  const pendingAnswer = new Promise<void>((_, reject) => {
    failAnswer = reject;
  });
  const invoke = vi
    .fn()
    .mockResolvedValue(undefined)
    .mockReturnValueOnce(pendingAnswer);
  vi.stubGlobal("grove", { invoke });
  HTMLElement.prototype.scrollTo = vi.fn();
  return { invoke, failAnswer };
}

it("回答の二重送信を防ぎ、送信に失敗しても回答を残して入力欄に再試行できるエラーを表示する", async () => {
  const { invoke, failAnswer } = pauseAnswer();
  const request = { id: "first", kind: "input", text: "対象は？" };
  const view = render(waitingFor(request));
  const reply = screen.getByRole<HTMLInputElement>("textbox", {
    name: /回答|Reply/,
  });
  const answerForm = reply.form;
  if (!answerForm) throw Error("Missing reply form");
  fireEvent.change(reply, { target: { value: "作業中のファイル" } });
  fireEvent.submit(answerForm);
  fireEvent.submit(answerForm);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "answer",
    "session",
    "first",
    "作業中のファイル",
  );
  expect(reply.readOnly).toBe(true);
  await act(async () => failAnswer(new Error("SQLITE_FULL")));
  view.rerender(waitingFor({ ...request }));
  expect(screen.getByRole("alert").textContent).toContain("SQLITE_FULL");
  expect(reply.value).toBe("作業中のファイル");
  expect(reply.readOnly).toBe(false);
  await act(async () => fireEvent.submit(answerForm));
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith(
    "answer",
    "session",
    "first",
    "作業中のファイル",
  );
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.submit(answerForm);
  expect(invoke).toHaveBeenCalledTimes(2);
  view.rerender(waitingFor({ ...request, id: "second" }));
  const nextReply = screen.getByRole<HTMLInputElement>("textbox", {
    name: /回答|Reply/,
  });
  expect(nextReply.value).toBe("");
  expect(nextReply.readOnly).toBe(false);
});

it("承認の送信中はすべての選択肢を無効にし、古いエラーを改訂後のパッチに表示しない", async () => {
  const { invoke, failAnswer } = pauseAnswer();
  const approval = {
    id: "original",
    kind: "approval",
    text: "patch",
    options: ["decline", "accept"],
  };
  const view = render(waitingFor(approval));
  const allow = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: /許可|Allow/ });
  const decline = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: /拒否|Decline/ });
  fireEvent.click(allow());
  fireEvent.click(decline());
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "answer",
    "session",
    "original",
    "accept",
  );
  expect(allow().disabled).toBe(true);
  expect(decline().disabled).toBe(true);
  view.rerender(
    waitingFor({ ...approval, id: "revised", text: "updated patch" }),
  );
  await act(async () => failAnswer(new Error("expired")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(decline().disabled).toBe(false);
  await act(async () => fireEvent.click(decline()));
  expect(invoke).toHaveBeenLastCalledWith(
    "answer",
    "session",
    "revised",
    "decline",
  );
});

it("活動ログで回答した承認要求を識別でき、判断内容を設定言語で表示する", () => {
  const context = { sid: "session", time: 1 };
  render(
    <ActivityLog
      filter="Tools"
      events={[
        { ...context, seq: 8, kind: "approval", text: "original patch" },
        { ...context, seq: 9, kind: "approval", text: "revised patch" },
        { ...context, seq: 10, kind: "decision", text: "#9 decline" },
      ]}
    />,
  );
  expect(
    screen.getByText("承認依頼 #9").closest("article")?.textContent,
  ).toContain("revised patch");
  expect(screen.getByText("#9 拒否")).toBeTruthy();
});

it("IMEの変換中と確定キーでは回答せず、確定後の明示的な送信だけを受け付ける", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  HTMLElement.prototype.scrollTo = vi.fn();
  render(waitingFor({ id: "compose", kind: "input", text: "対象は？" }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "回答" });
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "たいしょう" } });
  fireEvent.submit(input.form!);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input, { data: "対象" });
  fireEvent.change(input, { target: { value: "対象" } });
  expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => fireEvent.submit(input.form!));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "answer",
    "session",
    "compose",
    "対象",
  );
});

it("再読み込み後は同じ質問だけに下書きを復元し、送信後は下書きを消す", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  HTMLElement.prototype.scrollTo = vi.fn();
  const question = { id: "original", kind: "input", text: "対象は？" };
  const reply = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "回答" });
  const before = render(waitingFor(question));
  fireEvent.change(reply(), { target: { value: "集計表の2行目" } });
  before.unmount();
  const after = render(waitingFor(question));
  expect(reply().value).toBe("集計表の2行目");
  after.rerender(waitingFor({ ...question, id: "new-question" }));
  expect(reply().value).toBe("");
  after.rerender(waitingFor(question));
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => fireEvent.submit(reply().form!));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "answer",
    "session",
    "original",
    "集計表の2行目",
  );
  after.unmount();
  render(waitingFor(question));
  expect(reply().value).toBe("");
});
