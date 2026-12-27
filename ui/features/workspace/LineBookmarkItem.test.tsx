// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LineBookmarkItem } from "./LineBookmarkItem.tsx";

afterEach(cleanup);

it("行ブックマークの名前をIME変換中に送信せず、確定後に名前を保存して解除する", async () => {
  const rename = vi.fn(async (_name: string) => {});
  const remove = vi.fn(async () => {});
  const bookmark = {
    id: "bookmark",
    path: "notes.txt",
    anchor: {
      line: 2,
      documentVersion: "file",
      lineVersion: "line",
    },
  };
  render(
    <ul>
      <LineBookmarkItem
        bookmark={bookmark}
        open={() => {}}
        rename={rename}
        remove={remove}
      />
    </ul>,
  );
  const edit = screen.getByRole("button", {
    name: "行ブックマークの名前を変更 · notes.txt:2",
  });
  fireEvent.click(edit);
  const name = screen.getByRole("textbox", { name: "ブックマーク名" });
  fireEvent.change(name, { target: { value: "ここを確認" } });
  fireEvent.keyDown(name, { key: "Enter", isComposing: true });
  expect(rename).not.toHaveBeenCalled();
  fireEvent.keyDown(name, { key: "Enter" });
  await waitFor(() =>
    expect(rename).toHaveBeenCalledExactlyOnceWith("ここを確認"),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "行ブックマークを解除 · notes.txt:2",
    }),
  );
  await waitFor(() => expect(remove).toHaveBeenCalledOnce());
});
