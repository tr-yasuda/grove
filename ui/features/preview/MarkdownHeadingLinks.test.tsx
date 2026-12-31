// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import Preview from "./Preview.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("Markdown の目次を選ぶとプレビュー内の見出しに移動してフォーカスする", async () => {
  const user = userEvent.setup();
  const { container } = render(
    <Preview sql={false} text={"- [使い方](#使い方)\n\n## 使い方"} />,
  );
  const panel = container.querySelector<HTMLDivElement>(".document-preview")!;
  const heading = screen.getByRole("heading", { name: "使い方", level: 2 });
  panel.scrollTop = 25;
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 50, 400, 100),
  );
  vi.spyOn(heading, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 300, 400, 20),
  );
  const url = window.location.href;

  await user.click(screen.getByRole("link", { name: "使い方" }));

  expect(panel.scrollTop).toBe(275);
  expect(document.activeElement).toBe(heading);
  expect(window.location.href).toBe(url);
});

it("Tab で目次を選び Enter を押すとパーセント符号化された参照先へ移動する", async () => {
  const user = userEvent.setup();
  render(
    <Preview
      sql={false}
      text={"[節へ][section]\n\n[section]: #%E7%AF%80\n\n## 節"}
    />,
  );
  const link = screen.getByRole("link", { name: "節へ" });

  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("combobox", { name: "文字サイズ" }),
  );
  await user.tab();
  expect(document.activeElement).toBe(link);
  fireEvent.keyDown(link, { key: "Enter", isComposing: true });
  expect(document.activeElement).toBe(link);
  await user.keyboard("{Enter}");

  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "節" }),
  );
});

it("Markdown の見出しに一致するリンクだけを有効にし、HTML と外部参照を無害化する", async () => {
  const user = userEvent.setup();
  const { container } = render(
    <Preview
      sql={false}
      text={[
        "[Markdown 目次](#section)",
        "[対象のないリンク](#html-only)",
        "[別ファイル](other.md#section)",
        "[外部サイト](https://example.invalid/#section)",
        "[壊れたフラグメント](#%FF)",
        "![外部画像](https://example.invalid/a.png)",
        "",
        '<a href="#section" data-markdown-link="section" tabindex="0">HTML リンク</a>',
        '<h2 id="section" data-markdown-heading="section">HTML の偽の移動先</h2>',
        '<h2 id="html-only">HTML 専用の見出し</h2>',
        "",
        "## Section",
      ].join("\n")}
    />,
  );

  expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
    "Markdown 目次",
  ]);
  expect(container.querySelector("[href], [id], img")).toBeNull();
  const url = window.location.href;
  const link = screen.getByRole("link", { name: "Markdown 目次" });
  await user.click(screen.getByText("HTML リンク"));
  expect(document.activeElement).not.toBe(
    screen.getByRole("heading", { name: "Section" }),
  );
  await user.click(screen.getByText("外部サイト"));
  expect(window.location.href).toBe(url);

  await user.click(link);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Section" }),
  );
});

it("装飾付きの見出しが重複するときに指定された二つ目へ移動する", async () => {
  const user = userEvent.setup();
  render(
    <Preview
      sql={false}
      text={"[二つ目の接続](#api-接続-1)\n\n## **API** 接続\n\n## API 接続"}
    />,
  );
  const [, secondHeading] = screen.getAllByRole("heading", {
    name: "API 接続",
  });

  await user.click(screen.getByRole("link", { name: "二つ目の接続" }));

  expect(document.activeElement).toBe(secondHeading);
});
it("文字参照で指定した見出しには移動でき、非表示の見出しへのリンクは無効にする", () => {
  render(
    <Preview
      sql={false}
      text={
        "[日へ](#&#x65E5;) [同じ日へ](&#35;日) [非表示](#hidden)\n\n# 日\n\n<div hidden>\n\n# Hidden\n\n</div>"
      }
    />,
  );
  expect(screen.queryByRole("link", { name: "非表示" })).toBeNull();
  for (const name of ["日へ", "同じ日へ"]) {
    fireEvent.click(screen.getByRole("link", { name }));
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "日" }),
    );
  }
});

it("画像が取り除かれたリンクや空のリンクを飛ばして読めるリンクにフォーカスする", async () => {
  const user = userEvent.setup();
  render(
    <Preview
      sql={false}
      text={"[![案内](badge.svg)](#節) [](#節) [**案内**](#節)\n\n# 節"}
    />,
  );
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("combobox", { name: "文字サイズ" }),
  );
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("link", { name: "案内" }),
  );
  expect(screen.getAllByRole("link")).toHaveLength(1);
});
