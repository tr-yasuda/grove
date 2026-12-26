import { expect, test } from "vitest";
import { macPath } from "../src/platform/macPath.ts";

test("Apple Silicon では既存の検索順を保ち Homebrew を補う", () => {
  expect(macPath("/custom:/usr/bin::/bin", "arm64")).toBe(
    "/custom:/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/sbin",
  );
});

test("Intel Mac で PATH が未設定なら標準のコマンドを探せる", () => {
  expect(macPath(undefined, "x64")).toBe(
    "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  );
});
