// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { ThreeTextChanges } from "./ThreeTextChanges.tsx";
import type { ThreeTextDiff } from "./threeTextDiff.ts";

afterEach(cleanup);

const labels = ["元の設定", "候補 A", "候補 B"] as const;

it("キーボードで変更箇所を前後し、3つの抜粋と行番号を読める", async () => {
  const user = userEvent.setup();
  const result: ThreeTextDiff = {
    lines: [
      ["port=80\n", "host=local\n", "log=info"],
      ["port=81\n", "host=local\n", "log=debug"],
      ["port=82\n", "host=local\n", "log=trace"],
    ],
    changes: [
      {
        ranges: [
          { start: 0, end: 1 },
          { start: 0, end: 1 },
          { start: 0, end: 1 },
        ],
      },
      {
        ranges: [
          { start: 2, end: 3 },
          { start: 2, end: 3 },
          { start: 2, end: 3 },
        ],
      },
    ],
  };
  render(<ThreeTextChanges result={result} labels={labels} />);

  expect(screen.getByRole("status").textContent).toContain("1 / 2");
  expect(
    within(screen.getByRole("region", { name: "元の設定" })).getByText(
      "port=80",
    ),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "候補 A" })).getByText("port=81"),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "候補 B" })).getByText("port=82"),
  ).toBeTruthy();

  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "前の変更" }),
  );
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "次の変更" }),
  );
  await user.keyboard("{Enter}");
  expect(screen.getByRole("status").textContent).toContain("2 / 2");
  for (const [index, value] of [
    "log=info",
    "log=debug",
    "log=trace",
  ].entries()) {
    const excerpt = within(screen.getByRole("region", { name: labels[index] }));
    expect(excerpt.getByText("3")).toBeTruthy();
    expect(excerpt.getByText(value)).toBeTruthy();
  }

  await user.tab({ shift: true });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "前の変更" }),
  );
  await user.keyboard(" ");
  expect(screen.getByRole("status").textContent).toContain("1 / 2");
  const number = screen.getByRole("spinbutton", { name: "変更番号" });
  await user.clear(number);
  await user.type(number, "2{Enter}");
  expect(screen.getByRole("status").textContent).toContain("2 / 2");
  expect(document.activeElement).toBe(number);
  await user.clear(number);
  await user.type(number, "1{Enter}");
  expect(screen.getByRole("status").textContent).toContain("1 / 2");
});

it("片側だけの変更と、同じ内容に変わった2候補を区別する", async () => {
  const user = userEvent.setup();
  const result: ThreeTextDiff = {
    lines: [
      ["first\n", "separator\n", "last\n"],
      ["first\n", "separator\n", "shared\n"],
      ["other\n", "separator\n", "shared\n"],
    ],
    changes: [
      {
        ranges: [
          { start: 0, end: 1 },
          { start: 0, end: 1 },
          { start: 0, end: 1 },
        ],
      },
      {
        ranges: [
          { start: 2, end: 3 },
          { start: 2, end: 3 },
          { start: 2, end: 3 },
        ],
      },
    ],
  };
  render(<ThreeTextChanges result={result} labels={labels} />);
  const first = () => within(screen.getByRole("region", { name: "候補 A" }));
  const second = () => within(screen.getByRole("region", { name: "候補 B" }));

  expect(first().getByText("基準と同じ")).toBeTruthy();
  expect(second().getByText("基準と異なる")).toBeTruthy();
  expect(screen.queryByText("この区間では候補2件が同じです。")).toBeNull();

  await user.click(screen.getByRole("button", { name: "次の変更" }));

  expect(first().getByText("基準と異なる")).toBeTruthy();
  expect(second().getByText("基準と異なる")).toBeTruthy();
  expect(screen.getByText("この区間では候補2件が同じです。")).toBeTruthy();
});

it("行なしと空行を区別し、末尾に改行がない候補を示す", () => {
  const result: ThreeTextDiff = {
    lines: [[], ["\n"], ["value"]],
    changes: [
      {
        ranges: [
          { start: 0, end: 0 },
          { start: 0, end: 1 },
          { start: 0, end: 1 },
        ],
      },
    ],
  };
  render(<ThreeTextChanges result={result} labels={labels} />);
  const base = within(screen.getByRole("region", { name: "元の設定" }));
  const first = within(screen.getByRole("region", { name: "候補 A" }));
  const second = within(screen.getByRole("region", { name: "候補 B" }));

  expect(base.getByText("この区間に行はありません。")).toBeTruthy();
  expect(first.getByText("空行")).toBeTruthy();
  expect(first.getByText("基準と異なる")).toBeTruthy();
  expect(first.queryByText("末尾改行なし")).toBeNull();
  expect(second.getByText("value")).toBeTruthy();
  expect(second.getByText("末尾改行なし")).toBeTruthy();
});

it("長い1行と多数の行の末尾まで抜粋のページを前後できる", async () => {
  const user = userEvent.setup();
  const longLine = "冒頭" + "x".repeat(12_000) + "😀長い行の末尾\n";
  const manyLines = Array.from(
    { length: 150 },
    (_, index) => `追加行 ${index + 1}\n`,
  );
  const result: ThreeTextDiff = {
    lines: [[], [longLine, ...manyLines], []],
    changes: [
      {
        ranges: [
          { start: 0, end: 0 },
          { start: 0, end: 151 },
          { start: 0, end: 0 },
        ],
      },
    ],
  };
  render(<ThreeTextChanges result={result} labels={labels} />);
  const candidate = within(screen.getByRole("region", { name: "候補 A" }));
  let next = candidate.getByRole("button", { name: "次の抜粋" });
  expect(candidate.getByText(/^冒頭/).textContent?.length).toBeLessThan(
    longLine.length,
  );
  expect(candidate.queryByText(/長い行の末尾/)).toBeNull();
  expect(candidate.queryByText("追加行 150")).toBeNull();

  await user.click(next);
  expect(candidate.getByText(/😀長い行の末尾/)).toBeTruthy();
  expect(candidate.queryByText(/^冒頭/)).toBeNull();
  expect(document.activeElement).toBe(next);

  const previous = candidate.getByRole("button", { name: "前の抜粋" });
  await user.click(previous);
  expect(candidate.getByText(/^冒頭/)).toBeTruthy();

  for (let page = 0; page < 10; page++) {
    next = candidate.getByRole("button", { name: "次の抜粋" });
    if (next.getAttribute("aria-disabled") === "true") break;
    await user.click(next);
  }
  expect(candidate.getByText("追加行 150")).toBeTruthy();
});

it.each([
  [0, "先頭"],
  [2, "2 行目の後"],
  [3, "末尾（3 行目の後）"],
] as const)("基準の行がない区間でも挿入位置 %i を読める", (at, description) => {
  const base = ["A\n", "B\n", "C\n"];
  const result: ThreeTextDiff = {
    lines: [base, base.toSpliced(at, 0, "X\n"), base.toSpliced(at, 0, "Y\n")],
    changes: [
      {
        ranges: [
          { start: at, end: at },
          { start: at, end: at + 1 },
          { start: at, end: at + 1 },
        ],
      },
    ],
  };
  render(<ThreeTextChanges result={result} labels={labels} />);
  expect(
    within(screen.getByRole("region", { name: "元の設定" })).getByText(
      description,
    ),
  ).toBeTruthy();
});

it("同じに見える先頭のBOMやタブを表示で区別できる", async () => {
  const user = userEvent.setup();
  const range = { start: 0, end: 1 };
  render(
    <ThreeTextChanges
      labels={labels}
      result={{
        lines: [["\ufeffconst\ta\n"], ["const a\n"], ["const a\n"]],
        changes: [{ ranges: [range, range, range] }],
      }}
    />,
  );
  expect(screen.getByText("BOM")).toBeTruthy();
  await user.click(screen.getByRole("checkbox", { name: "空白を表示" }));
  expect(screen.getByText("const→a")).toBeTruthy();
  expect(screen.getAllByText("const·a")).toHaveLength(2);
});

it("長い1行の最初の差まで3欄を一緒に移動し、先頭へ戻れる", async () => {
  const user = userEvent.setup();
  const range = { start: 0, end: 1 };
  const prefix = "a".repeat(1024 * 1024);
  render(
    <ThreeTextChanges
      labels={labels}
      result={{
        lines: [[prefix + "X"], [prefix + "Y"], [prefix + "Z"]],
        changes: [{ ranges: [range, range, range] }],
      }}
    />,
  );
  await user.click(
    screen.getByRole("button", { name: "最初に異なる文字へ移動" }),
  );
  for (const last of ["X", "Y", "Z"])
    expect(screen.getByText(new RegExp("a+" + last + "$"))).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "行頭に戻る" }));
  expect(screen.queryByText(/a+X$/)).toBeNull();
});
