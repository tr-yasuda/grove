import { expect, test } from "vitest";
import { crc32 } from "./crc32.ts";

test("文書の部品全体と画像内の同じバイト列から CRC-32 の標準検査値を得る", () => {
  const bytes = new TextEncoder().encode("123456789");
  expect(crc32(bytes)).toBe(0xcbf43926);
  expect(crc32(Uint8Array.of(0xff, ...bytes, 0x80), 1, 10)).toBe(0xcbf43926);
  expect(crc32(new Uint8Array())).toBe(0);
});
