import { expect, it } from "vitest";
import { selectSources } from "./api.ts";

type TreeEntry = [
  mode: string,
  type: string,
  bytes: number | "-",
  path: string,
];
const blob = "d".repeat(40);
function treeListing(entries: TreeEntry[]) {
  return Buffer.from(
    entries
      .map(
        ([mode, type, bytes, path]) =>
          `${mode} ${type} ${blob} ${bytes}\t${path}\0`,
      )
      .join(""),
  );
}

it("ソースと参照先の一覧を分け、1件と合計の読込上限に達したことを数えられる", () => {
  const oneFile = 256 * 1024;
  const accepted = Array.from(
    { length: 24 },
    (_, index) => `module-${index}.ts`,
  );
  const listing = treeListing([
    ["160000", "commit", "-", "vendor"],
    ["120000", "blob", 8, "linked.ts"],
    ["100644", "blob", 2, "config.json"],
    ["100644", "blob", oneFile + 1, "oversize.ts"],
    ...accepted.map((path): TreeEntry => ["100644", "blob", oneFile, path]),
    ["100644", "blob", 1, "over-total.ts"],
    ["100755", "blob", 0, "executable.rs"],
  ]);
  const result = selectSources(listing);
  expect(result.files).toEqual(
    new Set([
      "linked.ts",
      "config.json",
      "oversize.ts",
      ...accepted,
      "over-total.ts",
      "executable.rs",
    ]),
  );
  expect(result.scriptFiles).toEqual(
    new Set(["oversize.ts", ...accepted, "over-total.ts"]),
  );
  expect(result.sourceCount).toBe(27);
  expect(result.selected).toEqual([
    ...accepted.map((path) => ({ id: blob, path, size: oneFile })),
    { id: blob, path: "executable.rs", size: 0 },
  ]);
});

it("空ファイルでも1024件まで選び、残りのソースを解析対象の総数に含める", () => {
  const entries = Array.from({ length: 1025 }, (_, index): TreeEntry => [
    "100644",
    "blob",
    0,
    `file-${index}.js`,
  ]);
  const result = selectSources(treeListing(entries));
  expect(result).toMatchObject({ sourceCount: 1025 });
  expect(result.selected.map(({ path }) => path)).toEqual(
    entries.slice(0, 1024).map((entry) => entry[3]),
  );
  expect(result.scriptFiles.has("file-1024.js")).toBe(true);
});
