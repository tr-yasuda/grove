import { expect, it } from "vitest";
import { checkDocument } from "./validate.ts";

it("TOMLの構文エラーを実際に誤記した行と列に表示し、修正すると消える", () => {
  const path = "設定.toml";
  const invalid = 'title = "店頭"\ncount = !\n';
  expect(checkDocument(path, invalid)).toEqual([
    { line: 2, column: 9, message: expect.stringContaining("invalid value") },
  ]);
  expect(checkDocument(path, invalid.replace("!", "10"))).toEqual([]);
});
