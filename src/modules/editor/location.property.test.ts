import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { editorLines } from "./location.ts";

const line = fc.record({
  prefix: fc.array(fc.constantFrom("a", "文", "🚀", "e\u0301"), {
    maxLength: 20,
  }),
  matches: fc.boolean(),
  newline: fc.constantFrom("\n", "\r", "\r\n"),
});

test.prop(
  [
    fc.array(line, { minLength: 1, maxLength: 40 }),
    fc.boolean(),
    fc.integer({ min: 1, max: 41 }),
  ],
  propertySettings(150),
)(
  "検索位置は BOM と改行の種類にかかわらず、指定行からの UTF-16 列を示す",
  async (lines, bom, fromLine) => {
    const query = "検索語";
    const content =
      (bom ? "\uFEFF" : "") +
      lines
        .map(
          ({ prefix, matches, newline }) =>
            prefix.join("") + (matches ? query + query : "なし") + newline,
        )
        .join("");
    const actual = [];
    for await (const match of editorLines(content, fromLine, query))
      actual.push(match);
    const expected = lines.flatMap(({ prefix, matches }, index) =>
      matches && index + 1 >= fromLine
        ? [{ line: index + 1, column: prefix.join("").length + 1 }]
        : [],
    );
    expect(actual.map(({ line, column }) => ({ line, column }))).toEqual(
      expected,
    );
    for (const { start, end, column } of actual) {
      const row = content.slice(start, end);
      expect(row).not.toMatch(/[\r\n\uFEFF]/u);
      expect(row.slice(column - 1)).toBe(query + query);
    }
  },
);
