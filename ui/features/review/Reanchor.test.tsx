// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { deferred } from "../../../test/deferred.ts";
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

it("読み込みに失敗したら再試行でき、手動で確定した新しい行のコメントへフォーカスを渡す", async () => {
  const pending = deferred<string>();
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("temporarily unavailable"))
    .mockResolvedValueOnce(changes)
    .mockResolvedValueOnce({ before: "", after: "prefix\nsame\nsuffix\n" })
    .mockReturnValueOnce(pending.promise);
  vi.stubGlobal("grove", { invoke });
  const followMove = vi.fn();
  const user = userEvent.setup();
  render(
    <Reanchor
      note={note}
      target="latest"
      disabled={false}
      followMove={followMove}
    />,
  );
  const preview = () => screen.getByRole("button", { name: "引き継ぎを確認" });
  await user.click(preview());
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("spinbutton")).toBeNull();
  await user.click(preview());
  expect((await screen.findByRole<HTMLInputElement>("spinbutton")).value).toBe(
    "2",
  );
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("button", { name: "この位置に引き継ぐ" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "reanchor",
    "session",
    "draft",
    "old",
    "latest",
    2,
  );
  expect(followMove).toHaveBeenCalledExactlyOnceWith(pending.promise);
  await act(async () => pending.resolve("moved-note"));
});

it("同じファイルの中でも対象だった側が消えたら確認できる位置を表示しない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([{ ...changes[0], status: "D" }]);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<Reanchor note={note} target="latest" disabled={false} />);
  await user.click(screen.getByRole("button", { name: "引き継ぎを確認" }));
  expect(
    await screen.findByText(/最新の差分に同じ抜粋がありません/),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "changes",
    "session",
    "base",
    "latest",
  );
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByText(/最新の差分に同じ抜粋がありません/)).toBeNull();
  expect(screen.getByRole("button", { name: "引き継ぎを確認" })).toBeTruthy();
});
