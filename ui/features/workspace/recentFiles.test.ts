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
const version = "b".repeat(64);

it("壊れた保存項目を除いて同じセッションの有効な履歴を復元する", () => {
  const location = {
    path: "src/main.ts",
    line: 12,
    column: 5,
    version,
    kind: "edited",
  };
  localStorage.setItem(
    "grove.recentFiles",
    JSON.stringify([
      null,
      28,
      {},
      { sessionId: 12 },
      { sessionId: "C" },
      { sessionId: "B", paths: "old-format.txt" },
      {
        sessionId: "A",
        paths: ["src/main.ts", "", 1, "src/main.ts", "notes.txt"],
        locations: [
          null,
          5,
          {},
          { ...location, path: null },
          { ...location, path: "" },
          { path: "missing-line.ts" },
          { ...location, line: "12" },
          { ...location, line: 1.5 },
          { ...location, line: 0 },
          { path: "missing-column.ts", line: 12 },
          { ...location, column: "5" },
          { ...location, column: 1.5 },
          { ...location, column: 0 },
          { path: "missing-version.ts", line: 12, column: 5 },
          { ...location, version: 99 },
          { ...location, version: "bad" },
          { path: "missing-kind.ts", line: 12, column: 5, version },
          { ...location, kind: "unknown" },
          location,
        ],
      },
      { sessionId: "B", paths: ["b.txt"], locations: {} },
    ]),
  );
  const { result, rerender } = renderHook(useRecentFiles, {
    initialProps: "A",
  });
  expect(result.current.recentFiles).toEqual(["src/main.ts", "notes.txt"]);
  expect(result.current.recentLocations).toEqual([location]);
  rerender("B");
  expect(result.current.recentFiles).toEqual(["b.txt"]);
  expect(result.current.recentLocations).toEqual([]);
  rerender("C");
  expect(result.current.recentFiles).toEqual([]);
});

it("セッションを開いていない画面で受けた通知から履歴を作らない", () => {
  localStorage.setItem(
    "grove.recentFiles",
    `{"sessionId":"old","paths":["old.ts"]}`,
  );
  const { result, rerender } = renderHook(useRecentFiles, { initialProps: "" });
  act(() => {
    result.current.rememberFile("example.ts");
    result.current.rememberLocation({
      path: "example.ts",
      line: 2,
      column: 1,
      version,
      kind: "viewed",
    });
  });
  expect(result.current.recentFiles).toEqual([]);
  expect(result.current.recentLocations).toEqual([]);
  rerender("new");
  act(() => result.current.rememberFile("opened.ts"));
  expect(result.current.recentFiles).toEqual(["opened.ts"]);
  expect(result.current.recentLocations).toEqual([]);
});

it("容量不足ならこのセッションの古い位置を削り、他のセッションとファイル一覧を保護する", () => {
  const location = (line: number) => ({
    path: longDirectory + "/document.txt",
    line,
    column: 1,
    version,
    kind: "viewed" as const,
  });
  const { result, rerender, unmount } = renderHook(useRecentFiles, {
    initialProps: "A",
  });
  act(() => {
    result.current.rememberFile("a.txt");
    result.current.rememberLocation(location(1));
  });
  rerender("B");
  act(() => {
    result.current.rememberFile("b.txt");
    for (let line = 2; line <= 14; line++)
      result.current.rememberLocation(location(line));
  });
  const retained = [14, 13, 12, 11, 10, 9, 8, 7].map(location);
  expect(result.current.recentLocations).toEqual(retained);
  expect(result.current.recentFiles).toEqual(["b.txt"]);
  expect(
    localStorage.getItem("grove.recentFiles")!.length * 2,
  ).toBeLessThanOrEqual(256 * 1024);
  unmount();
  const reopened = renderHook(useRecentFiles, { initialProps: "A" });
  expect(reopened.result.current.recentFiles).toEqual(["a.txt"]);
  expect(reopened.result.current.recentLocations).toEqual([location(1)]);
  reopened.rerender("B");
  expect(reopened.result.current.recentLocations).toEqual(retained);
});

it("位置を1件も保存できない場合は他のセッションの履歴を維持する", () => {
  const { result, rerender } = renderHook(useRecentFiles, {
    initialProps: "previous",
  });
  const paths = Array.from(
    { length: 9 },
    (_, index) => longDirectory + `/${index}.txt`,
  );
  act(() => {
    for (const path of paths) result.current.rememberFile(path);
  });
  const existing = localStorage.getItem("grove.recentFiles");
  expect(existing!.length * 2).toBeLessThanOrEqual(256 * 1024);
  rerender("another");
  act(() =>
    result.current.rememberLocation({
      path: longDirectory + "/new.txt",
      line: 2,
      column: 1,
      version,
      kind: "viewed",
    }),
  );
  expect(result.current.recentLocations).toEqual([]);
  expect(localStorage.getItem("grove.recentFiles")).toBe(existing);
  rerender("previous");
  expect(result.current.recentFiles).toEqual(paths.slice().reverse());
});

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

it("旧形式のファイルを保持し、保存した編集箇所を同じ位置の再訪でも保持する", () => {
  localStorage.setItem(
    "grove.recentFiles",
    JSON.stringify([{ sessionId: "A", paths: ["legacy.txt"] }]),
  );
  const { result, rerender, unmount } = renderHook(useRecentFiles, {
    initialProps: "A",
  });
  const saved = {
    path: "legacy.txt",
    line: 1,
    column: 1,
    version: "a".repeat(64),
    kind: "edited" as const,
  };
  expect(result.current.recentFiles).toEqual(["legacy.txt"]);
  expect(result.current.recentLocations).toEqual([]);
  act(() => {
    result.current.rememberLocation(saved);
    result.current.rememberLocation({ ...saved, kind: "viewed" });
  });
  expect(result.current.recentLocations).toEqual([saved]);
  rerender("B");
  expect(result.current.recentLocations).toEqual([]);
  unmount();

  const reopened = renderHook(() => useRecentFiles("A"));
  expect(reopened.result.current.recentFiles).toEqual(["legacy.txt"]);
  expect(reopened.result.current.recentLocations).toEqual([saved]);
});

it("位置履歴は新しい順に50件を保持する", () => {
  const { result } = renderHook(() => useRecentFiles("session"));
  act(() => {
    for (let line = 1; line <= 51; line++)
      result.current.rememberLocation({
        path: "file.txt",
        line,
        column: 1,
        version: "a".repeat(64),
        kind: "viewed",
      });
  });
  expect(result.current.recentLocations.map(({ line }) => line)).toEqual(
    Array.from({ length: 50 }, (_, index) => 51 - index),
  );
});
