import assert from "node:assert/strict";
import { fc, test } from "@fast-check/vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { pathFields } from "./pathFields.ts";

const path = fc.oneof(
  fc
    .uint8Array({ min: 1, minLength: 1, maxLength: 100 })
    .map((bytes) => Buffer.from(bytes)),
  fc
    .constantFrom("日本語", "\uFEFFname", "\\xff", "�", "a\nb")
    .map((name) => Buffer.from(name)),
  fc
    .array(fc.constantFrom("a", "/", "\uFEFF", "名", "🌱", "\t", "\\xff"), {
      minLength: 1,
      maxLength: 20,
    })
    .map((segments) => Buffer.from(segments.join(""))),
);

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const literalBytes =
  " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^`_abcdefghijklmnopqrstuvwxyz{|}~";

function expectedField(bytes: Buffer) {
  try {
    return utf8.decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  return {
    escaped: Array.from(bytes, (byte) => {
      const character = String.fromCharCode(byte);
      return literalBytes.includes(character)
        ? character
        : `\\x${byte.toString(16).padStart(2, "0")}`;
    }).join(""),
  };
}

const fieldSeparator = Buffer.of(0);
function encodeFields(paths: Buffer[]) {
  return Buffer.concat(paths.flatMap((bytes) => [bytes, fieldSeparator]));
}

test.prop([fc.array(path, { maxLength: 20 })], propertySettings(200))(
  "Git の UTF-8 パスはそのまま保持し、読めないパスは仕様どおり表示専用にする",
  (paths) => {
    assert.deepEqual(pathFields(encodeFields(paths)), paths.map(expectedField));
    const invalid = Buffer.from([0x20, 0xff, 0x7e, 0x5c, 0x0a]);
    const validLookalike = " \\xff~\\x5c\\x0a";
    const mixed = [
      Buffer.from("\uFEFFname"),
      invalid,
      Buffer.from(validLookalike),
      ...paths,
    ];
    assert.deepEqual(pathFields(encodeFields(mixed)), [
      "\uFEFFname",
      { escaped: validLookalike },
      validLookalike,
      ...paths.map(expectedField),
    ]);
  },
);

test.prop(
  [fc.array(path, { minLength: 1, maxLength: 20 })],
  propertySettings(100),
)("完全なパスの後でも末尾の NUL を欠いたパス一覧を拒否する", (paths) => {
  const truncated = encodeFields(paths).subarray(0, -1);
  assert.throws(() => pathFields(truncated), /パス一覧が途中で途切れました/);
});
