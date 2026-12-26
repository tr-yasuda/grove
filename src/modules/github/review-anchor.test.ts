import { expect, test } from "vitest";
import { matchesReviewAnchor } from "./review-anchor.ts";

test("削除範囲を変更前の行番号で照合する", () => {
  const patch =
    "@@ -8,2 +14,1 @@\n-削除した行\n-末尾の行\n\\ No newline at end of file\n+追加した行";
  expect(
    matchesReviewAnchor(patch, {
      side: "LEFT",
      startLine: 8,
      line: 9,
      excerpt: "削除した行\n末尾の行",
    }),
  ).toBe(true);
});

test("差分が途中で欠けたハンクは利用しない", () => {
  const patch = "@@ -8,2 +14,2 @@\n-変更前\n+変更後";
  expect(
    matchesReviewAnchor(patch, { side: "RIGHT", line: 14, excerpt: "変更後" }),
  ).toBe(false);
});
