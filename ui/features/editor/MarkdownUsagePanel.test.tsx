// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MarkdownUsagePanel } from "./MarkdownUsagePanel.tsx";

afterEach(cleanup);

const title = "見出しへのリンクを検索";
const match = {
  path: "docs/guide.md",
  line: 12,
  column: 8,
  excerpt: "[手順](../README.md#準備-1)",
  version: "saved-version",
};
const matches = {
  kind: "matches",
  label: "準備",
  slug: "準備-1",
  path: "README.md",
  localOnly: false,
  matches: [match],
  unread: 0,
  omitted: 0,
  limited: false,
} as const;

it("見出しとリンク元の位置を確認し、選んだリンクを開く", () => {
  const open = vi.fn();
  render(
    <MarkdownUsagePanel
      result={{ ...matches, matches: [match] }}
      open={open}
      close={vi.fn()}
    />,
  );
  const panel = screen.getByRole("region", { name: title });
  expect(within(panel).getByText("README.md#準備-1")).toBeTruthy();
  fireEvent.click(
    within(panel).getByRole("button", {
      name: "docs/guide.md:12:8 [手順](../README.md#準備-1)",
    }),
  );
  expect(open).toHaveBeenCalledExactlyOnceWith(match);
});

it("検索中にパネルへフォーカスを移し、IME 変換中以外の Esc または閉じるボタンで中断する", () => {
  const close = vi.fn();
  render(
    <MarkdownUsagePanel
      result={{ kind: "loading" }}
      open={vi.fn()}
      close={close}
    />,
  );
  const panel = screen.getByRole("region", { name: title });
  expect(document.activeElement).toBe(panel);
  expect(within(panel).getByRole("status").textContent).toBe(
    "リンクを検索しています…",
  );

  const closeButton = within(panel).getByRole("button", { name: "閉じる" });
  closeButton.focus();
  fireEvent.keyDown(closeButton, { key: "Escape", isComposing: true });
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(closeButton, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
  fireEvent.click(closeButton);
  expect(close).toHaveBeenCalledTimes(2);
});

it("リンクが0件でも、検索の範囲と確認できなかった理由を示す", () => {
  const actions = { open: vi.fn(), close: vi.fn() };
  const { rerender } = render(
    <MarkdownUsagePanel
      result={{ ...matches, matches: [], localOnly: true }}
      {...actions}
    />,
  );
  const status = within(screen.getByRole("status"));
  expect(
    status.getByText("検索できた範囲ではリンクが見つかりませんでした。"),
  ).toBeTruthy();
  expect(
    status.getByText(/この文書内だけを検索.*保存してから検索し直してください/),
  ).toBeTruthy();

  rerender(
    <MarkdownUsagePanel
      result={{
        ...matches,
        matches: [],
        unread: 2,
        omitted: 3,
        limited: true,
      }}
      {...actions}
    />,
  );
  expect(status.queryByText(/この文書内だけを検索/)).toBeNull();
  expect(
    status.getByText("2 件のファイルを読み込めませんでした。"),
  ).toBeTruthy();
  expect(
    status.getByText("3 件のリンクの位置を確認できませんでした。"),
  ).toBeTruthy();
  expect(
    status.getByText(
      "検索上限に達しました。表示中の結果は検索できた範囲のものです。",
    ),
  ).toBeTruthy();
});

it("見出しがないときは検索の起点を案内し、移動が失敗しても結果を保持する", () => {
  const actions = { open: vi.fn(), close: vi.fn() };
  const { rerender } = render(
    <MarkdownUsagePanel result={{ kind: "missing" }} {...actions} />,
  );
  expect(screen.getByRole("status").textContent).toContain(
    "文書直下の見出し行にカーソルを置いてください。",
  );
  rerender(<MarkdownUsagePanel result={{ kind: "failed" }} {...actions} />);
  expect(screen.getByRole("alert").textContent).toBe(
    "リンクを検索できませんでした。",
  );

  rerender(
    <MarkdownUsagePanel
      result={{ ...matches, matches: [match] }}
      error="ファイルが変更されました。もう一度検索してください。"
      {...actions}
    />,
  );
  expect(screen.getByRole("alert").textContent).toBe(
    "ファイルが変更されました。もう一度検索してください。",
  );
  expect(
    screen.getByRole("button", { name: /docs\/guide.md:12:8/ }),
  ).toBeTruthy();
});

it("未読と位置不明が複数あっても、取得できたリンクへの移動を妨げない", () => {
  const open = vi.fn();
  render(
    <MarkdownUsagePanel
      result={{
        ...matches,
        unread: 2,
        omitted: 3,
        matches: [match, { ...match, column: 35 }],
      }}
      open={open}
      close={vi.fn()}
    />,
  );
  const status = screen.getByRole("status").textContent;
  expect(status).toContain("2 件のファイル");
  expect(status).toContain("3 件のリンク");
  fireEvent.click(screen.getByRole("button", { name: /guide.md:12:35/ }));
  expect(open).toHaveBeenCalledWith({ ...match, column: 35 });
});

it.each([
  ["size", "512 KiB"],
  ["timeout", "再試行"],
] as const)("%s で検索できなかったときに次の操作を伝える", (kind, action) => {
  render(
    <MarkdownUsagePanel result={{ kind }} close={vi.fn()} open={vi.fn()} />,
  );
  expect(screen.getByRole("status").textContent).toContain(action);
  expect(screen.getByRole("status").textContent).not.toContain(
    "見つかりません",
  );
});
