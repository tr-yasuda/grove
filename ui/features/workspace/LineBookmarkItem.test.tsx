// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { LineBookmarkItem } from "./LineBookmarkItem.tsx";

afterEach(cleanup);

const bookmark = {
  id: "bookmark",
  path: "notes.txt",
  anchor: {
    line: 2,
    documentVersion: "file",
    lineVersion: "line",
  },
};

it("行ブックマークの名前をIME変換中に送信せず、確定後に名前を保存して解除する", async () => {
  const rename = vi.fn(async (_name: string) => {});
  const remove = vi.fn(async () => {});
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

it("名前の保存に失敗しても入力を保持し、再試行中の連打を受け付けない", async () => {
  const pending = deferred<void>();
  const rename = vi
    .fn()
    .mockRejectedValueOnce(new Error("Profile is full"))
    .mockReturnValueOnce(pending.promise);
  render(
    <ul>
      <LineBookmarkItem
        bookmark={{ ...bookmark, name: "前の名前" }}
        open={vi.fn()}
        rename={rename}
        remove={vi.fn()}
      />
    </ul>,
  );
  const edit = screen.getByRole("button", {
    name: "行ブックマークの名前を変更 · 前の名前 · notes.txt:2",
  });
  fireEvent.click(edit);
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "ブックマーク名",
  });
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("前の名前");
  fireEvent.change(input, { target: { value: "  次に見る  " } });
  const save = screen.getByRole("button", { name: "保存" });
  fireEvent.click(save);
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /保存できませんでした/,
  );
  expect(input.value).toBe("  次に見る  ");
  fireEvent.click(save);
  fireEvent.click(save);
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.readOnly).toBe(true);
  expect(rename.mock.calls).toEqual([["次に見る"], ["次に見る"]]);
  await act(async () => pending.resolve());
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /行ブックマークの名前を変更/ }),
  );
});

it.each([
  {
    control: "Esc",
    cancel: (input: HTMLElement) => fireEvent.keyDown(input, { key: "Escape" }),
  },
  {
    control: "取消",
    cancel: () => fireEvent.click(screen.getByRole("button", { name: "取消" })),
  },
])(
  "$control で名前の編集を取り消すと前の名前とフォーカスを保つ",
  ({ cancel }) => {
    const rename = vi.fn();
    render(
      <ul>
        <LineBookmarkItem
          bookmark={{ ...bookmark, name: "元の名前" }}
          open={vi.fn()}
          rename={rename}
          remove={vi.fn()}
        />
      </ul>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /行ブックマークの名前を変更/ }),
    );
    const input = screen.getByRole("textbox", { name: "ブックマーク名" });
    fireEvent.change(input, { target: { value: "書きかけ" } });
    fireEvent.keyDown(input, { key: "ArrowLeft" });
    cancel(input);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.getByRole("button", { name: "元の名前 · notes.txt:2" }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /行ブックマークの名前を変更/ }),
    );
    expect(rename).not.toHaveBeenCalled();
  },
);

it("消えたファイルの行は開けず、解除に失敗したら残して再試行できる", async () => {
  const open = vi.fn();
  const focusList = vi.fn();
  const pending = deferred<void>();
  const remove = vi
    .fn()
    .mockRejectedValueOnce(new Error("Storage is blocked"))
    .mockReturnValueOnce(pending.promise);
  render(
    <ul>
      <LineBookmarkItem
        bookmark={bookmark}
        missing
        open={open}
        rename={vi.fn()}
        remove={remove}
        focusList={focusList}
      />
    </ul>,
  );
  const missing = screen.getByRole<HTMLButtonElement>("button", {
    name: "notes.txt:2 · ファイル一覧にありません",
  });
  expect(missing.disabled).toBe(true);
  fireEvent.click(missing);
  expect(open).not.toHaveBeenCalled();
  const removeButton = screen.getByRole("button", {
    name: "行ブックマークを解除 · notes.txt:2",
  });
  removeButton.focus();
  fireEvent.click(removeButton);
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /保存できませんでした/,
  );
  expect(focusList).not.toHaveBeenCalled();
  fireEvent.click(removeButton);
  fireEvent.click(removeButton);
  fireEvent.click(
    screen.getByRole("button", {
      name: "行ブックマークの名前を変更 · notes.txt:2",
    }),
  );
  expect(remove).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("textbox")).toBeNull();
  await act(async () => pending.resolve());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(focusList).toHaveBeenCalledOnce();
});
