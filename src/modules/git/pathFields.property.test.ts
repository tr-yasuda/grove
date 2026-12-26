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
);

test.prop([fc.array(path, { maxLength: 20 })], propertySettings(200))(
  "Git の各パスを独立に判定し、操作可能な名前と表示専用のバイト列を混同しない",
  (paths) => {
    const fields = pathFields(
      Buffer.concat(paths.flatMap((bytes) => [bytes, Buffer.of(0)])),
    );
    assert.equal(fields.length, paths.length);
    paths.forEach((bytes, i) => {
      const field = fields[i];
      const decoded = bytes.toString();
      if (Buffer.from(decoded).equals(bytes)) {
        assert.equal(field, decoded);
      } else {
        assert.ok(typeof field !== "string");
        const raw = field.escaped.replace(/\\x([\da-f]{2})/g, (_, hex) =>
          String.fromCharCode(parseInt(hex, 16)),
        );
        assert.deepEqual(Buffer.from(raw, "latin1"), bytes);
      }
    });
  },
);
