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

it("Git が引用したパスのバイト列と制御文字を元のファイル名へ戻す", () => {
  const path =
    String.raw`"b/old\t\"` + String.raw`name\\\343\201\202.ts"` + "\t";
  const [file] = parseGitHubDiff(`diff --git a/temp b/temp
--- /dev/null
+++ ${path}
@@ -0,0 +1 @@
+ready
`);
  expect(file?.path).toBe('old\t"name\\あ.ts');
  expect(selectGitHubLines(file!, "RIGHT", 1, 1)).toEqual({
    path: 'old\t"name\\あ.ts',
    side: "RIGHT",
    line: 1,
    excerpt: "ready",
  });
});

it.each([
  ["不明なエスケープ", String.raw`"b/bad\q.ts"`],
  ["1バイトを超える8進表記", String.raw`"b/bad\400.ts"`],
  ["不正な UTF-8", String.raw`"b/bad\377.ts"`],
  ["終了していない引用", '"b/bad.ts'],
  ["別のプレフィックス", "a/bad.ts"],
])("不正なファイル名（%s）への行コメントを候補に出さない", (_reason, path) => {
  expect(
    parseGitHubDiff(`diff --git a/temp b/temp
--- /dev/null
+++ ${path}
@@ -0,0 +1 @@
+ready
`),
  ).toEqual([]);
});

it.each([
  ["不正なヘッダー", "@@ header\n-old\n+new"],
  ["安全な整数の範囲を超えた行", "@@ -9007199254740992 +1 @@\n-old\n+new"],
  ["宣言された変更前の行数を超えた削除", "@@ -0,0 +1 @@\n-old\n+new"],
  ["宣言された変更後の行数を超えた追加", "@@ -1 +0,0 @@\n+new\n-old"],
])("壊れたハンク（%s）を選択できない", (_reason, hunk) => {
  const [file] = parseGitHubDiff(`diff --git a/settings.ts b/settings.ts
--- a/settings.ts
+++ b/settings.ts
${hunk}
`);
  expect(file?.path).toBe("settings.ts");
  expect(selectGitHubLines(file!, "RIGHT", 1, 1)).toBeUndefined();
});
