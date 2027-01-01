// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { YamlAnchorList } from "./YamlAnchorList.tsx";

afterEach(cleanup);

it("参照上から同じ定義に結び付くアンカーと他の参照へ移動できる", () => {
  const text =
    "base: &shared one\nfirst: *shared\nnext: *shared\nbase2: &shared two\nother: *shared\n";
  const definition = { name: "shared", start: 6, end: 13, document: 1 };
  const current = { name: "shared", start: 25, end: 32, document: 1 };
  const next = { name: "shared", start: 39, end: 46, document: 1 };
  const secondDefinition = { name: "shared", start: 54, end: 61, document: 1 };
  const secondReference = { name: "shared", start: 73, end: 80, document: 1 };
  const onJump = vi.fn();
  render(
    <YamlAnchorList
      text={text}
      cursor={32}
      index={{
        kind: "ready",
        anchors: [
          { ...definition, references: [current, next] },
          { ...secondDefinition, references: [secondReference] },
        ],
        unresolved: [],
        invalidDocuments: [],
      }}
      onJump={onJump}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: /定義 &shared/ }));
  expect(onJump).toHaveBeenLastCalledWith(expect.objectContaining(definition));
  fireEvent.click(screen.getByRole("button", { name: /参照 \*shared.*next/ }));
  expect(onJump).toHaveBeenLastCalledWith(expect.objectContaining(next));
  expect(screen.queryByRole("button", { name: /other:/ })).toBeNull();
});

it("未使用、未解決、構文エラーで調べられない文書を区別する", () => {
  const text = "base: &unused one\nunbound: *missing\n---\nbroken: [";
  const onJump = vi.fn();
  render(
    <YamlAnchorList
      text={text}
      cursor={0}
      index={{
        kind: "ready",
        anchors: [
          { name: "unused", start: 6, end: 13, document: 1, references: [] },
        ],
        unresolved: [{ name: "missing", start: 27, end: 35, document: 1 }],
        invalidDocuments: [2],
      }}
      onJump={onJump}
    />,
  );

  expect(screen.getByText(/文書 2 は解析できませんでした/)).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /未使用 &unused.*文書 1.*1:7/ }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /未解決 \*missing.*文書 1.*2:10/ }),
  ).toBeTruthy();

  fireEvent.change(screen.getByRole("combobox", { name: "表示" }), {
    target: { value: "unresolved" },
  });
  expect(screen.queryByRole("button", { name: /未使用 &unused/ })).toBeNull();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "アンカー名で絞り込む" }),
    {
      target: { value: "*missing" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: /未解決 \*missing/ }));
  expect(onJump).toHaveBeenLastCalledWith({
    name: "missing",
    start: 27,
    end: 35,
    document: 1,
  });
});

it("アンカー上から参照を表示し、長い一覧の後半へ移動できる", () => {
  const lines = [
    "base: &common",
    ...Array.from({ length: 96 }, (_, number) => `ref${number}: *common`),
  ];
  const text = lines.join("\n");
  const starts = [...text.matchAll(/\*common/g)].map((match) => match.index);
  const references = starts.map((start) => ({
    name: "common",
    start,
    end: start + 7,
    document: 1,
  }));
  render(
    <YamlAnchorList
      text={text}
      cursor={6}
      index={{
        kind: "ready",
        anchors: [
          { name: "common", start: 6, end: 13, document: 1, references },
        ],
        unresolved: [],
        invalidDocuments: [],
      }}
      onJump={vi.fn()}
    />,
  );

  expect(screen.getAllByRole("listitem").length).toBeLessThan(
    references.length,
  );
  expect(screen.queryByRole("button", { name: /ref95:/ })).toBeNull();
  const next = screen.getByRole("button", { name: "次のページ" });
  screen.getByRole("list").scrollTop = 1400;
  fireEvent.click(next);
  expect(screen.getByRole("list").scrollTop).toBe(0);
  fireEvent.click(next);
  expect(
    screen.getByRole("button", { name: /参照 \*common.*ref95:/ }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "前のページ" }));
  expect(screen.queryByRole("button", { name: /ref95:/ })).toBeNull();
});

it("長い未解決の参照を名前で絞り込み、一致がなければ項目を消す", () => {
  const name = "x".repeat(150);
  const text = "k: *" + name;
  render(
    <YamlAnchorList
      cursor={3}
      text={text}
      index={{
        kind: "ready",
        anchors: [],
        unresolved: [{ name, start: 3, end: text.length, document: 1 }],
        invalidDocuments: Array.from({ length: 10 }, (_, i) => i + 2),
      }}
      onJump={vi.fn()}
    />,
  );
  expect(screen.getByText(/ほか 2 件/)).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("related");
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "unresolved" },
  });
  expect(screen.getByText(/それより前に定義/)).toBeTruthy();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "*xxx" } });
  expect(screen.getByRole("button", { name: /未解決 .*…/ })).toBeTruthy();
  fireEvent.change(search, { target: { value: "*abc" } });
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.getByText(/表示できる項目がありません/)).toBeTruthy();
});
