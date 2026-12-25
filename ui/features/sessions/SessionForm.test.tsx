// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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
    fireEvent.click(screen.getByTestId("create"));
    expect(invoke).toHaveBeenCalledOnce();
    form.unmount();
    await act(async () => {
      reply.resolve({ id: "late-session" });
    });
    expect(created).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  },
);

it("セッション作成に失敗しても再試行でき、成功時に一度だけ切り替わる", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("Invalid path"))
    .mockResolvedValueOnce({ id: "created" });
  vi.stubGlobal("grove", { invoke });
  const created = vi.fn();
  render(
    <SessionForm
      modal="New session"
      id=""
      initialRepo="/repo"
      initialName="project"
      created={created}
      close={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByTestId("create"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Invalid path",
  );
  await act(async () => {
    fireEvent.click(screen.getByTestId("create"));
  });
  expect(created).toHaveBeenCalledExactlyOnceWith("created");
});
