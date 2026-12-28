import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc, test } from "@fast-check/vitest";
import { afterAll, beforeAll, expect } from "vitest";
import { prepareReplacement } from "../src/modules/workspace/replacementPlan.ts";
import { searchText } from "../src/modules/workspace/searchText.ts";
import { propertySettings } from "./properties/settings.ts";

let cwd: string;
beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), "grove-replace-property-"));
  execFileSync("git", ["init", "-q"], { cwd });
});
afterAll(() => {
  if (cwd) rmSync(cwd, { recursive: true, force: true });
});

const row = fc.record({
  chunks: fc.array(fc.constantFrom("", "間", "🚀", "e\u0301"), {
    minLength: 2,
    maxLength: 6,
  }),
  newline: fc.constantFrom("\r", "\n", "\r\n"),
  selected: fc.boolean(),
});

test.prop(
  [
    row,
    fc.array(row, { maxLength: 8 }),
    fc.constantFrom("", "🌲", "$&", "aa"),
    fc.boolean(),
    fc.boolean(),
  ],
  propertySettings(80),
)(
  "選択した行の重ならない一致をリテラルで置換し、未選択行、BOM、改行を保つ",
  async (first, rest, replacement, withBom, withFinalNewline) => {
    const path = "売上 [Q4] $notes.txt";
    const file = join(cwd, path);
    try {
      const query = "aaa";
      const lines = [first, ...rest].map(
        ({ chunks, newline, selected }, index) => ({
          chunks,
          selected: index === 0 || selected,
          newline: index === rest.length && !withFinalNewline ? "" : newline,
        }),
      );
      const original =
        (withBom ? "\uFEFF" : "") +
        lines
          .map(({ chunks, newline }) => "行:" + chunks.join(query) + newline)
          .join("");
      writeFileSync(file, original, { flag: "wx" });
      const { matches } = await searchText(cwd, "session", query);
      expect(matches.map(({ line }) => line)).toEqual(
        lines.map((_, index) => index + 1),
      );
      const rows = matches
        .filter(({ line }) => lines[line - 1].selected)
        .map(({ path, line, version, identity }) => ({
          path,
          line,
          version,
          identity,
        }));
      const preview = await prepareReplacement(cwd, {
        query,
        replacement,
        rows: [...rows, rows[0]],
      });
      const expected =
        (withBom ? "\uFEFF" : "") +
        lines
          .map(
            ({ chunks, newline, selected }) =>
              "行:" + chunks.join(selected ? replacement : query) + newline,
          )
          .join("");
      expect(preview).toHaveLength(1);
      expect(preview[0]).toMatchObject({
        path,
        before: original,
        after: expected,
      });
      expect(preview[0].changes).toEqual(
        lines.flatMap(({ chunks, selected }, index) =>
          selected
            ? [
                {
                  line: index + 1,
                  before: "行:" + chunks.join(query),
                  after: "行:" + chunks.join(replacement),
                  count: chunks.length - 1,
                },
              ]
            : [],
        ),
      );
      expect(readFileSync(file, "utf8")).toBe(original);
    } finally {
      rmSync(file, { force: true });
    }
  },
);
