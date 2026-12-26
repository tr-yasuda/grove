// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { marked } from "marked";
import Preview from "./Preview.tsx";

it("Markdown の変換に失敗しても画面を維持し、次の文書を表示できる", () => {
  vi.spyOn(marked, "parse").mockImplementationOnce(() => {
    throw new RangeError();
  });
  const view = render(<Preview sql={false} text="変換できない文書" />);
  expect(screen.getByText("Markdown を表示できませんでした。")).toBeTruthy();
  view.rerender(<Preview sql={false} text="# 別の文書" />);
  expect(screen.getByRole("heading", { name: "別の文書" })).toBeTruthy();
});
