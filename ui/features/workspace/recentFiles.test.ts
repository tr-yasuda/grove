// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useRecentFiles } from "./recentFiles.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("一つのセッションのファイル履歴が容量上限を超えたら古いパスから除く", () => {
  const directory = Array.from({ length: 12 }, () =>
    String.fromCharCode(1).repeat(200),
  ).join("/");
  const paths = Array.from(
    { length: 10 },
    (_, index) => directory + "/" + index + ".txt",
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
