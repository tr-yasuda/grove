import { toUSVString } from "node:util";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc, test } from "@fast-check/vitest";
import { write } from "../src/modules/git/files.ts";
import { propertySettings } from "./properties/settings.ts";

const contents = fc
  .array(
    fc.constantFrom("a", "\n", "\r\n", "名", "🌱", "\uFEFF", "e\u0301", "\t"),
    { maxLength: 20 },
  )
  .map((parts) => parts.join(""));
const invalid = fc.constantFrom("\0", "\uD800", "\uDC00");
const saveRequest = fc.record({
  basis: fc.constantFrom("original", "current", "stale"),
  replacement: fc.oneof(contents, contents, invalid),
});
const MAX_ADDITIONAL_SAVES = 8;

test.prop(
  [contents, fc.array(saveRequest, { maxLength: MAX_ADDITIONAL_SAVES })],
  propertySettings(40),
)(
  "同時に依頼された保存を受付順に処理し、バイト列を維持して拒否された依頼の後も保存を続ける",
  async (original, additionalRequests) => {
    const directory = await realpath(
      await mkdtemp(join(tmpdir(), "grove-property-")),
    );
    const name = "編集中.ts";
    const file = join(directory, name);
    try {
      await writeFile(file, original);
      let expectedContent = original;
      const requests = [
        { basis: "current", replacement: "最初の保存\r\n" },
        { basis: "original", replacement: "古い版からの保存" },
        { basis: "current", replacement: "\uD800" },
        { basis: "current", replacement: "\uFEFF保存を再開" },
        ...additionalRequests,
      ];
      const submissions = requests.map(({ basis, replacement }) => {
        const expected =
          basis === "current"
            ? expectedContent
            : basis === "original"
              ? original
              : "not a generated buffer";
        const accepted =
          expected === expectedContent &&
          !replacement.includes("\0") &&
          toUSVString(replacement) === replacement;
        if (accepted) expectedContent = replacement;
        return { expected, replacement, accepted };
      });
      const results = await Promise.allSettled(
        submissions.map(({ expected, replacement }) =>
          write(directory, name, expected, replacement),
        ),
      );
      assert.deepEqual(
        results.map((result) => result.status === "fulfilled"),
        submissions.map((request) => request.accepted),
      );
      assert.deepEqual(await readFile(file), Buffer.from(expectedContent));
      assert.deepEqual(await readdir(directory), [name]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  30_000,
);
