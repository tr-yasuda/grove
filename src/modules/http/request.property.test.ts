import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { requestAtLine } from "./request.ts";

const block = fc.record({
  path: fc.integer({ min: 0, max: 1000 }),
  label: fc.constantFrom("orders", "catalog", "pending", "archived"),
  bodyLines: fc.array(
    fc
      .array(fc.constantFrom("a", "ñ", "日", "🌱", "e\u0301", " ", "\t"), {
        maxLength: 16,
      })
      .map((parts) => parts.join("")),
    { minLength: 1, maxLength: 5 },
  ),
});

test.prop(
  [
    fc.array(block, { minLength: 2, maxLength: 6 }),
    fc.constantFrom("\n", "\r\n"),
  ],
  propertySettings(100),
)(
  "複数の HTTP リクエストからカーソルを置いたものを選び、本文の表記と改行を保つ",
  (blocks, newline) => {
    const fileLines: string[] = [];
    const selections = blocks.map(({ path, label, bodyLines }, index) => {
      const url = `http://localhost:3000/operation-${path}?`;
      const separatorLine = fileLines.length + 1;
      fileLines.push(
        ...(index === 0 ? ["\uFEFF# .http を開く"] : [`### ${label}`]),
        "// このブロックを送信する",
        `POST ${url}`,
        `X-Label:\t ${label}  \t`,
        "",
        ...bodyLines,
      );
      return {
        separatorLine,
        endLine: fileLines.length,
        request: {
          line: separatorLine + 2,
          method: "POST",
          url,
          headers: [["X-Label", label]],
          body: bodyLines.join(newline),
        },
      };
    });
    const source = fileLines.join(newline);
    for (const { separatorLine, endLine, request } of selections)
      for (let line = separatorLine; line <= endLine; line++)
        expect(requestAtLine(source, line)).toEqual({
          kind: "preview",
          request,
        });
  },
);
