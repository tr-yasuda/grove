import { crc32, deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { validateScreenshotPng } from "./validateScreenshotPng.ts";

const signature = Buffer.from("89504e470d0a1a0a", "hex");
function chunk(type: string, data: Buffer) {
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length);
  result.write(type, 4, "ascii");
  data.copy(result, 8);
  result.writeUInt32BE(
    crc32(result.subarray(4, result.length - 4)),
    result.length - 4,
  );
  return result;
}

function indexedImage(scanlines: number[]) {
  const header = Buffer.from("00000002000000010803000000", "hex");
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("PLTE", Buffer.from([0, 128, 0, 100, 40, 0])),
    chunk("IDAT", deflateSync(Buffer.from(scanlines))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

it("パレットの外を参照する PNG を、フィルターを戻して拒否する", async () => {
  const valid = indexedImage([1, 1, 0]);
  const invalid = indexedImage([1, 1, 1]);
  expect((await validateScreenshotPng(valid)).status).toBe("saved");
  expect((await validateScreenshotPng(invalid)).status).toBe("invalid");
});
