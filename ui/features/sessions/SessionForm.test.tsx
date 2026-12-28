// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SessionForm } from "./SessionForm.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["New session", "Rename"])(
  "フォームを閉じた後に届いた「%s」の応答は無視する",
  async (modal) => {
    const reply = deferred<unknown>();
    const invoke = vi.fn(() => reply.promise);
    vi.stubGlobal("grove", { invoke });
    const created = vi.fn(),
      close = vi.fn();
    const form = render(
      <SessionForm
        modal={modal}
        id="current"
        initialRepo="/repo"
        initialName="project"
        created={created}
        close={close}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: modal === "Rename" ? "保存" : "セッションを作成",
      }),
    );
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      ...(modal === "Rename"
        ? ["rename", "current", "project"]
        : ["create", "/repo", "project", "codex"]),
    );
    form.unmount();
    await act(async () => {
      reply.resolve({ id: "late-session" });
    });
    expect(created).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  },
);

it("セッション作成に失敗しても再試行でき、成功時に一度だけ切り替わる", async () => {
  const user = userEvent.setup();
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("Invalid path"))
    .mockResolvedValueOnce({ id: "created" });
  vi.stubGlobal("grove", { invoke });
  const created = vi.fn();
  const refreshPending = vi.fn();
  render(
    <SessionForm
      modal="New session"
      id=""
      initialRepo="/repo"
      initialName="project"
      created={created}
      close={vi.fn()}
      refreshPending={refreshPending}
    />,
  );
  await user.click(screen.getByRole("button", { name: "セッションを作成" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Invalid path",
  );
  expect(refreshPending).toHaveBeenCalledOnce();
  expect(created).not.toHaveBeenCalled();
  await user.clear(screen.getByLabelText("Git リポジトリ"));
  await user.type(screen.getByLabelText("Git リポジトリ"), "/corrected");
  await user.click(screen.getByRole("button", { name: "セッションを作成" }));
  expect(created).toHaveBeenCalledExactlyOnceWith("created");
  expect(invoke.mock.calls).toEqual([
    ["create", "/repo", "project", "codex"],
    ["create", "/corrected", "project", "codex"],
  ]);
  expect(refreshPending).toHaveBeenCalledTimes(2);
});

it("フォルダー選択を取り消したり開けなかったりしても入力した作業先を保持する", async () => {
  const user = userEvent.setup();
  const first = deferred<undefined>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(Error("フォルダーを開けません"))
    .mockResolvedValueOnce("/selected");
  vi.stubGlobal("grove", { invoke });
  render(
    <SessionForm
      id=""
      modal="New session"
      initialRepo="/typed"
      initialName=""
      created={vi.fn()}
      close={vi.fn()}
    />,
  );
  const repo = screen.getByLabelText("Git リポジトリ");
  const browse = screen.getByRole("button", { name: "参照" });
  const submit = screen.getByRole("button", { name: "セッションを作成" });
  await user.click(browse);
  await user.click(submit);
  await user.click(browse);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("choose");
  expect(repo).toHaveProperty("readOnly", true);
  await act(async () => first.resolve(undefined));
  expect(repo).toHaveProperty("value", "/typed");
  await user.click(browse);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "フォルダーを開けません",
  );
  expect(repo).toHaveProperty("value", "/typed");
  await user.click(browse);
  expect(repo).toHaveProperty("value", "/selected");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("名前の変更が失敗したら元のセッションに再試行し、成功してからフォームを閉じる", async () => {
  const user = userEvent.setup();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockRejectedValueOnce(Error("名前を保存できません"))
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  const close = vi.fn();
  const created = vi.fn();
  render(
    <SessionForm
      id="invoice"
      modal="Rename"
      initialName="請求書"
      initialRepo="/repo"
      close={close}
      created={created}
    />,
  );
  const input = screen.getByRole("textbox", { name: "セッション名" });
  await user.type(input, "の承認");
  const save = screen.getByRole("button", { name: "保存" });
  await user.click(save);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "名前を保存できません",
  );
  expect(input).toHaveProperty("value", "請求書の承認");
  expect(close).not.toHaveBeenCalled();
  await user.click(save);
  expect(close).toHaveBeenCalledOnce();
  expect(created).not.toHaveBeenCalled();
  expect(invoke.mock.calls).toEqual([
    ["rename", "invoice", "請求書の承認"],
    ["rename", "invoice", "請求書の承認"],
  ]);
});
