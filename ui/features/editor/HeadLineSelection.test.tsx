// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HeadLineSelection } from "./HeadLineSelection.tsx";

afterEach(cleanup);

it("同じ行の別の候補を前後の本文で確認し、自分で確定した範囲だけを調べる", () => {
  const onSelect = vi.fn();
  render(
    <HeadLineSelection
      source={"import\r\nsame\r\n"}
      start={2}
      end={2}
      head={"same\nother\nsame\nlast\n"}
      onSelect={onSelect}
    />,
  );
  const preview = screen.getByRole("textbox", { name: "HEAD の本文" });
  expect(preview).toHaveProperty("selectionStart", 0);
  expect(preview).toHaveProperty("selectionEnd", 4);
  expect(screen.getByText(/一致する箇所が複数/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "次の一致" }));
  expect(preview).toHaveProperty("selectionStart", 11);
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "選んだ行の履歴を表示" }));
  expect(onSelect).toHaveBeenCalledWith(3, 3);
});

it("元と一致しない場合は自動で範囲を決めず、手で選んだ終端の次行を含めない", () => {
  const onSelect = vi.fn();
  render(
    <HeadLineSelection
      source="updated"
      start={1}
      end={1}
      head={"abc\ndef\nghi\n"}
      onSelect={onSelect}
    />,
  );
  const confirm = screen.getByRole("button", { name: "選んだ行の履歴を表示" });
  expect(confirm).toHaveProperty("disabled", true);
  const preview = screen.getByRole("textbox", { name: "HEAD の本文" });
  fireEvent.select(preview, { target: { selectionStart: 1, selectionEnd: 8 } });
  fireEvent.click(confirm);
  expect(onSelect).toHaveBeenCalledWith(1, 2);
});

it("一致がないときは検索へ移り、変換確定の Enter を無視して末尾の改行がない行を選ぶ", () => {
  const onSelect = vi.fn();
  render(
    <HeadLineSelection
      source="changed"
      start={1}
      end={1}
      head={"start\n配送料"}
      onSelect={onSelect}
    />,
  );
  const search = screen.getByRole("searchbox");
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: "送料" } });
  fireEvent.keyDown(search, { key: "Enter", isComposing: true });
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "Enter", keyCode: 229 });
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "Enter" });
  const preview = screen.getByRole("textbox");
  expect(document.activeElement).toBe(preview);
  expect(preview).toHaveProperty("selectionStart", 7);
  fireEvent.click(screen.getByRole("button", { name: "次の一致" }));
  fireEvent.click(screen.getByRole("button", { name: "選んだ行の履歴を表示" }));
  expect(onSelect).toHaveBeenCalledWith(2, 2);
});

it.each([
  ["first\nlast", false],
  ["first\nlast\n", true],
  ["", true],
] as const)(
  "本文末尾のカーソルが実在する行にあれば選択できる (%j)",
  (head, disabled) => {
    const onSelect = vi.fn();
    render(
      <HeadLineSelection
        source="changed"
        start={1}
        end={1}
        head={head}
        onSelect={onSelect}
      />,
    );
    const preview = screen.getByRole("textbox");
    fireEvent.select(preview, {
      target: { selectionStart: head.length, selectionEnd: head.length },
    });
    const confirm = screen.getByRole("button", {
      name: "選んだ行の履歴を表示",
    });
    expect(confirm).toHaveProperty("disabled", disabled);
    fireEvent.click(confirm);
    expect(onSelect.mock.calls).toEqual(disabled ? [] : [[2, 2]]);
  },
);

it("検索語を変えたら以前の一致行を確定せず、次の一致で先頭から選ぶ", () => {
  const onSelect = vi.fn();
  render(
    <HeadLineSelection
      source="before"
      start={1}
      end={1}
      head={"a\nbefore\na"}
      onSelect={onSelect}
    />,
  );
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "a" } });
  const confirm = screen.getByRole("button", { name: "選んだ行の履歴を表示" });
  expect(confirm).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "次の一致" }));
  fireEvent.click(confirm);
  expect(onSelect).toHaveBeenCalledWith(1, 1);
});
