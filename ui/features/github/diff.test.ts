import { expect, it } from "vitest";
import { parseGitHubDiff, selectGitHubLines } from "./diff.ts";

it("改名後のパスで削除と追加と文脈の行番号を対応付ける", () => {
  const [file] =
    parseGitHubDiff(String.raw`diff --git a/before.ts "b/\343\201\202.ts"
--- a/before.ts
+++ "b/\343\201\202.ts"
@@ -10,2 +20,3 @@
-old row
+new row
 context
+more content
\ No newline at end of file
`);
  expect(file?.path).toBe("あ.ts");
  expect(selectGitHubLines(file!, "LEFT", 10, 10)).toEqual({
    path: "あ.ts",
    line: 10,
    side: "LEFT",
    excerpt: "old row",
  });
  expect(selectGitHubLines(file!, "RIGHT", 22, 20)).toEqual({
    path: "あ.ts",
    line: 22,
    side: "RIGHT",
    startLine: 20,
    startSide: "RIGHT",
    excerpt: "new row\ncontext\nmore content",
  });
});

it("削除したファイルの旧パスを使い、ハンクを越えた範囲と途中で欠けたハンクを退ける", () => {
  const [file] = parseGitHubDiff(`diff --git a/deleted.txt b/deleted.txt
--- a/deleted.txt
+++ /dev/null
@@ -1 +0,0 @@
-sample
@@ -2 +0,0 @@
-deleted line
@@ -5,2 +0,0 @@
-available line
`);
  expect(file?.path).toBe("deleted.txt");
  expect(selectGitHubLines(file!, "LEFT", 2, 2)?.excerpt).toBe("deleted line");
  expect(selectGitHubLines(file!, "LEFT", 1, 2)).toBeUndefined();
  expect(selectGitHubLines(file!, "LEFT", 5, 5)).toBeUndefined();
});
