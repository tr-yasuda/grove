import { expect, it } from "vitest";
import { ignoredHelmDirectories } from "./ignoreDirectories.ts";

it("リテラルの階層とディレクトリー名を Helm と同じ範囲に適用する", () => {
  const ignores = ignoredHelmDirectories(
    Buffer.from("\uFEFF# コメント\r\n/cache/\r\n.tmp/   \r\nfiles/assets/\n"),
  );
  expect(["cache", "nested/.tmp", "files/assets"].map(ignores)).toEqual([
    true,
    true,
    true,
  ]);
  expect(
    ["nested/cache", "assets", "nested/files/assets", ".tmp-bak"].map(ignores),
  ).toEqual([false, false, false, false]);
});

it("グロブ・否定の規則は Helm へ渡すため採取対象に残す", () => {
  expect(ignoredHelmDirectories(Buffer.from("cache-*/\n"))("cache-one")).toBe(
    false,
  );
  const ignores = ignoredHelmDirectories(Buffer.from("cache/\n!cache/test\n"));
  expect(ignores("cache")).toBe(false);
});
