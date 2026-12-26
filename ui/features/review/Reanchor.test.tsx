// @vitest-environment jsdom
import {
  cleanup,
  render,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import type { Note } from "../../../src/store.ts";
import { Reanchor } from "./Reanchor.tsx";

const note: Note = {
  id: "draft",
  sid: "session",
  base: "base",
  target: "old",
  path: "new.ts",
  oldPath: "old.ts",
  code: "same",
  text: "確認",
  start: 1,
  end: 1,
  side: "new",
  delivery: "draft",
  sent: 0,
  retryToken: "",
};
const changes = [{ path: note.path, oldPath: note.oldPath, status: "R" }];
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("同じ抜粋が複数ある場合、明示的に行を選んで確定するまでは移動しない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(changes)
    .mockResolvedValueOnce({ before: "old", after: "same\nother\nsame" })
    .mockRejectedValueOnce(Error("race"));
  vi.stubGlobal("grove", { invoke });
  render(<Reanchor note={note} target="latest" disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "引き継ぎを確認" }));
  expect(await screen.findByText(/複数/)).toBeTruthy();
  const field = screen.getByRole("spinbutton", { name: "引き継ぎ先の開始行" });
  const confirm = screen.getByRole("button", { name: "この位置に引き継ぐ" });
  fireEvent.click(confirm);
  fireEvent.change(field, { target: { value: "2" } });
  fireEvent.click(confirm);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith(
    "diff",
    "session",
    "base",
    "latest",
    "new.ts",
    "old.ts",
  );
  fireEvent.change(field, { target: { value: "3" } });
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  expect(invoke).toHaveBeenLastCalledWith(
    "reanchor",
    "session",
    "draft",
    "old",
    "latest",
    3,
  );
  expect(confirm.hasAttribute("disabled")).toBe(false);
});

it("変更前の抜粋は変更前のペインで照合し、版の変更時は確認をやり直す", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(changes)
    .mockResolvedValue({ before: "prefix\r\nsame\r\n", after: "deleted" });
  vi.stubGlobal("grove", { invoke });
  const props = {
    note: { ...note, code: "same\r\n", side: "old" as const },
    disabled: false,
  };
  const pane = render(<Reanchor {...props} key="latest" target="latest" />);
  fireEvent.click(screen.getByRole("button", { name: "引き継ぎを確認" }));
  expect(
    ((await screen.findByRole("spinbutton")) as HTMLInputElement).value,
  ).toBe("2");
  pane.rerender(<Reanchor {...props} key="next" target="next" />);
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("抜粋が残っていても差分が解消済みなら引き継ぎ先を提示しない", async () => {
  const invoke = vi.fn().mockResolvedValueOnce([]);
  vi.stubGlobal("grove", { invoke });
  render(<Reanchor note={note} target="latest" disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "引き継ぎを確認" }));
  expect(
    await screen.findByText(/最新の差分に同じ抜粋がありません/),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "この位置に引き継ぐ" }),
  ).toBeNull();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "changes",
    "session",
    "base",
    "latest",
  );
});
