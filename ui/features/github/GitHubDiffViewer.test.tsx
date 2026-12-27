// @vitest-environment jsdom
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { useState } from "react";
import { afterEach, it, expect, vi } from "vitest";
import { parseGitHubDiff, type GitHubDiffSelection } from "./diff.ts";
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
  expect(buttons()).toHaveLength(100);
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
  expect(buttons()).toHaveLength(100);
  fireEvent.click(screen.getByRole("button", { name: "前の差分" }));
  expect(buttons()[0].textContent).toBe("1");
  expect(buttons()[0].tabIndex).toBe(0);
});

it("行の範囲と左右を選び、ファイルを切り替えると元の行の選択を消す", () => {
  const files = parseGitHubDiff(`diff --git a/settings.ts b/settings.ts
--- a/settings.ts
+++ b/settings.ts
@@ -1,3 +1,3 @@
-old value
+new value
  unchanged
  tail
diff --git a/help.txt b/help.txt
--- a/help.txt
+++ b/help.txt
@@ -4 +4 @@
-old help
+new help
`);
  const select = vi.fn();
  function Panel() {
    const [selection, setSelection] = useState<GitHubDiffSelection>();
    return (
      <GitHubDiffViewer
        files={files}
        selection={selection}
        onSelect={(value) => {
          select(value);
          setSelection(value);
        }}
      />
    );
  }
  render(<Panel />);
  const removed = screen.getByRole("button", { name: "変更前 1" });
  const replacement = screen.getByRole("button", { name: "変更後 1" });
  const context = screen.getByRole("button", { name: "変更後 2" });
  expect(screen.queryByRole("button", { name: "変更前 2" })).toBeNull();
  removed.focus();
  fireEvent.keyDown(removed, { key: "ArrowDown", isComposing: true });
  expect(document.activeElement).toBe(removed);
  fireEvent.keyDown(removed, { key: "ArrowDown" });
  expect(document.activeElement).toBe(replacement);
  fireEvent.keyDown(replacement, { key: "ArrowUp" });
  expect(document.activeElement).toBe(removed);
  fireEvent.click(removed);
  expect(select).toHaveBeenLastCalledWith({
    path: "settings.ts",
    side: "LEFT",
    line: 1,
    excerpt: "old value",
  });
  fireEvent.click(replacement);
  expect(replacement.getAttribute("aria-pressed")).toBe("true");
  expect(removed.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(context);
  expect(select).toHaveBeenLastCalledWith({
    path: "settings.ts",
    side: "RIGHT",
    startSide: "RIGHT",
    startLine: 1,
    line: 2,
    excerpt: "new value\n unchanged",
  });
  expect(screen.getByText("settings.ts:1–2 (RIGHT)")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "行の選択を解除" }));
  expect(select).toHaveBeenLastCalledWith(undefined);
  expect(screen.queryByRole("status")).toBeNull();

  fireEvent.click(context);
  fireEvent.change(screen.getByRole("combobox", { name: "差分のファイル" }), {
    target: { value: "1" },
  });
  expect(select).toHaveBeenLastCalledWith(undefined);
  const nextFile = screen.getByRole("button", { name: "変更後 4" });
  expect(nextFile.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(nextFile);
  expect(select).toHaveBeenLastCalledWith({
    path: "help.txt",
    side: "RIGHT",
    line: 4,
    excerpt: "new help",
  });
});
