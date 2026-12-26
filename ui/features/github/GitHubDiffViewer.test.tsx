// @vitest-environment jsdom
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { GitHubDiffViewer } from "./GitHubDiffViewer.tsx";

afterEach(cleanup);
it("大きなハンクを分けて表示し、Tab で一度だけ入り矢印キーで選択行を移動する", () => {
  const lines = Array.from({ length: 1000 }, (_, i) => ({
    marker: "+" as const,
    text: "追加",
    RIGHT: i + 1,
  }));
  const select = vi.fn();
  render(
    <GitHubDiffViewer
      files={[
        { path: "file", hunks: [{ header: "@@ -0,0 +1,1000 @@", lines }] },
      ]}
      onSelect={select}
    />,
  );
  const buttons = () =>
    Array.from(screen.getByRole("table").querySelectorAll("button"));
  const first = buttons()[0];
  expect(buttons().length).toBeLessThan(1000);
  expect(buttons().filter((item) => item.tabIndex === 0)).toEqual([first]);
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(document.activeElement).toBe(buttons()[1]);
  fireEvent.click(buttons()[1]);
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ line: 2 }));
  const next = buttons().length + 1;
  fireEvent.click(screen.getByRole("button", { name: "次の差分" }));
  expect(buttons()[0].textContent).toBe(String(next));
  expect(buttons()[0].tabIndex).toBe(0);
});
