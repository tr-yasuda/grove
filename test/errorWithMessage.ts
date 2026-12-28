import { expect } from "vitest";

// Vitest 5.1.2 の toThrow に文字列や正規表現を直接渡すと、throw undefined でも成功する。
export function errorWithMessage(expected: string | RegExp) {
  return expect.objectContaining({
    message:
      typeof expected === "string"
        ? expect.stringContaining(expected)
        : expect.stringMatching(expected),
  });
}
