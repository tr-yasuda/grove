// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useRecentFiles } from "./recentFiles.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const longDirectory = Array.from({ length: 12 }, () =>
  String.fromCharCode(1).repeat(200),
).join("/");

it("一つのセッションのファイル履歴が容量上限を超えたら古いパスから除く", () => {
  const paths = Array.from(
    { length: 10 },
    (_, index) => longDirectory + "/" + index + ".txt",
  );
  const { result, unmount } = renderHook(() => useRecentFiles("session"));
  act(() => {
    for (const path of paths) result.current.rememberFile(path);
  });

  const serialized = localStorage.getItem("grove.recentFiles");
  expect(serialized).not.toBeNull();
  expect(serialized!.length * 2).toBeLessThanOrEqual(256 * 1024);
  const retained = paths.slice(1).reverse();
  expect(result.current.recentFiles).toEqual(retained);
  unmount();

  const reopened = renderHook(() => useRecentFiles("session"));
  expect(reopened.result.current.recentFiles).toEqual(retained);
});

it("同じファイルの再訪でセッションを新しい順に移し、自動再表示では順序を保つ", () => {
  const paths = Array.from(
    { length: 4 },
    (_, index) => longDirectory + "/" + index + ".txt",
  );
  const { result, rerender } = renderHook(useRecentFiles, {
    initialProps: "A",
  });
  const rememberFiles = () => {
    act(() => {
      for (const path of paths) result.current.rememberFile(path);
    });
  };
  const sessionOrder = () =>
    JSON.parse(localStorage.getItem("grove.recentFiles") ?? "[]").map(
      (entry: { sessionId: string }) => entry.sessionId,
    );

  rememberFiles();
  rerender("B");
  rememberFiles();
  rerender("A");
  act(() => result.current.rememberFile(paths[3], false));
  expect(sessionOrder()).toEqual(["B", "A"]);
  act(() => result.current.rememberFile(paths[3], true));
  expect(sessionOrder()).toEqual(["A", "B"]);
  rerender("C");
  rememberFiles();
  expect(sessionOrder()).toEqual(["C", "A"]);
});
