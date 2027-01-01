// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { BinaryDiffView } from "./BinaryDiffView.tsx";

afterEach(cleanup);

it("比較結果から最初に異なるバイトがあるページを開く", () => {
  const left = new Uint8Array(130);
  const right = left.slice();
  right[128] = 255;
  render(
    <BinaryDiffView
      left={left}
      right={right}
      index={{
        differentBytes: 1,
        firstDifference: 128,
        changedPages: Uint32Array.of(1),
      }}
    />,
  );

  expect(screen.getByText("1 バイトが異なります。")).toBeDefined();
  expect(screen.getByText("0x80–0x81（2 / 2 ページ）")).toBeDefined();
  expect(screen.getByText("FF")).toBeDefined();
});

it("通常のページ送りと差分ページ送りで異なる位置へ移動する", () => {
  const left = new Uint8Array(500);
  const right = left.slice();
  right[40] = 1;
  right[495] = 2;
  render(
    <BinaryDiffView
      left={left}
      right={right}
      index={{
        differentBytes: 2,
        firstDifference: 40,
        changedPages: Uint32Array.of(0, 3),
      }}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "次のページ" }));
  expect(screen.getByRole("status").textContent).toBe(
    "0x80–0xFF（2 / 4 ページ）",
  );
  fireEvent.click(screen.getByRole("button", { name: "次の差分ページ" }));
  expect(screen.getByRole("status").textContent).toBe(
    "0x180–0x1F3（4 / 4 ページ）",
  );
  expect(
    screen.getByRole("row", { current: "location" }).textContent,
  ).toContain("0x1E8");
  expect(
    screen
      .getByRole("button", { name: "次の差分ページ" })
      .hasAttribute("disabled"),
  ).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "前の差分ページ" }));
  expect(screen.getByRole("status").textContent).toBe(
    "0x0–0x7F（1 / 4 ページ）",
  );
});

it("キーボードでオフセットを指定し、範囲外なら表示位置を保つ", async () => {
  const user = userEvent.setup();
  const bytes = new Uint8Array(260);
  render(
    <BinaryDiffView
      left={bytes}
      right={bytes}
      index={{
        differentBytes: 0,
        firstDifference: null,
        changedPages: new Uint32Array(),
      }}
    />,
  );
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "次のページ" }),
  );
  await user.tab();
  const offset = screen.getByRole("textbox", { name: "オフセット" });
  expect(document.activeElement).toBe(offset);
  await user.keyboard("0x103{Enter}");
  expect(screen.getByRole("status").textContent).toBe(
    "0x100–0x103（3 / 3 ページ）",
  );
  expect(
    screen.getByRole("row", { current: "location" }).textContent,
  ).toContain("0x100");
  await user.clear(offset);
  await user.keyboard("260{Enter}");
  expect(screen.getByRole("alert").textContent).toContain("0x103");
  expect(screen.getByRole("status").textContent).toBe(
    "0x100–0x103（3 / 3 ページ）",
  );
});

it("相違と片側の EOF を色に頼らず区別する", () => {
  render(
    <BinaryDiffView
      left={Uint8Array.of(0, 42)}
      right={Uint8Array.of(1)}
      index={{
        differentBytes: 2,
        firstDifference: 0,
        changedPages: Uint32Array.of(0),
      }}
    />,
  );
  const row = screen.getByRole("row", { current: "location" });
  const left = within(row).getByRole("cell", { name: /差分 00.*差分 2A/u });
  const right = within(row).getByRole("cell", {
    name: /差分 01.*差分 ファイルの終端/u,
  });
  expect(within(left).getByText("2A")).toBeDefined();
  expect(within(right).getByText("EOF")).toBeDefined();
});

it("空のファイル同士は一致と表示する", () => {
  render(
    <BinaryDiffView
      left={new Uint8Array()}
      right={new Uint8Array()}
      index={{
        differentBytes: 0,
        firstDifference: null,
        changedPages: new Uint32Array(),
      }}
    />,
  );
  expect(screen.getByText("ファイルの内容は同じです。")).toBeDefined();
  expect(screen.queryByRole("table")).toBeNull();
});
