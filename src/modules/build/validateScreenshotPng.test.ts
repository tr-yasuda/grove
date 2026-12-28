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

function pngHeader({
  width = 2,
  height = 1,
  depth = 8,
  color = 3,
  interlace = 0,
} = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = color;
  header[12] = interlace;
  return chunk("IHDR", header);
}

const palette = chunk("PLTE", Buffer.from([0, 128, 0, 100, 40, 0]));
const end = chunk("IEND", Buffer.alloc(0));
const compressed = (scanlines: number[]) =>
  chunk("IDAT", deflateSync(Buffer.from(scanlines)));

function indexedImage(scanlines: number[], height = 1) {
  return Buffer.concat([
    signature,
    pngHeader({ height }),
    palette,
    compressed(scanlines),
    end,
  ]);
}

it("パレットの外を参照する PNG を、フィルターを戻して拒否する", async () => {
  const valid = indexedImage([1, 1, 0]);
  const invalid = indexedImage([1, 1, 1]);
  expect((await validateScreenshotPng(valid)).status).toBe("saved");
  expect((await validateScreenshotPng(invalid)).status).toBe("invalid");
});

it.each([
  ["上の画素", [0, 1, 0, 2, 0, 1], [0, 1, 0, 2, 1, 1]],
  ["平均", [0, 1, 1, 3, 1, 0], [0, 1, 1, 3, 1, 1]],
  ["Paeth", [0, 1, 0, 4, 0, 0], [0, 1, 0, 4, 0, 2]],
])(
  "%s を使う行のフィルターを戻してパレットの範囲を検査する",
  async (_label, valid, invalid) => {
    const png = indexedImage(valid, 2);
    expect(await validateScreenshotPng(png)).toEqual({
      status: "saved",
      width: 2,
      height: 2,
      png,
    });
    expect(await validateScreenshotPng(indexedImage(invalid, 2))).toEqual({
      status: "invalid",
    });
  },
);

it("パレットの全色を使える 1 ビット PNG と分割 IDAT を読める", async () => {
  const data = deflateSync(Buffer.from([0, 0b01000000]));
  const png = Buffer.concat([
    signature,
    pngHeader({ depth: 1 }),
    palette,
    chunk("tEXt", Buffer.from("Title\0Fixture")),
    chunk("IDAT", data.subarray(0, 3)),
    chunk("IDAT", data.subarray(3)),
    end,
  ]);
  expect(await validateScreenshotPng(png)).toEqual({
    status: "saved",
    width: 2,
    height: 1,
    png,
  });
});

it("Adam7 で記録した 3×3 の PNG は必要なパスがそろっている場合だけ保存できる", async () => {
  const scanlines = [0, 10, 0, 12, 0, 16, 18, 0, 11, 0, 17, 0, 13, 14, 15];
  const image = (rows: number[]) =>
    Buffer.concat([
      signature,
      pngHeader({ width: 3, height: 3, color: 0, interlace: 1 }),
      compressed(rows),
      end,
    ]);
  const png = image(scanlines);
  expect(await validateScreenshotPng(png)).toEqual({
    status: "saved",
    width: 3,
    height: 3,
    png,
  });
  expect(await validateScreenshotPng(image(scanlines.slice(0, -1)))).toEqual({
    status: "invalid",
  });
  expect(await validateScreenshotPng(image([...scanlines, 0, 0]))).toEqual({
    status: "invalid",
  });
});

it.each([
  ["パレットなし", [compressed([0, 0, 1]), end]],
  ["重複パレット", [palette, palette, compressed([0, 0, 1]), end]],
  [
    "空のパレット",
    [chunk("PLTE", Buffer.alloc(0)), compressed([0, 0, 1]), end],
  ],
  [
    "色の成分が不足したパレット",
    [chunk("PLTE", Buffer.alloc(4)), compressed([0, 0, 1]), end],
  ],
  [
    "256色を超えるパレット",
    [chunk("PLTE", Buffer.alloc(257 * 3)), compressed([0, 0, 1]), end],
  ],
  ["圧縮データなし", [palette, end]],
  ["破損した圧縮データ", [palette, chunk("IDAT", Buffer.from("invalid")), end]],
  ["無効なフィルター", [palette, compressed([5, 0, 1]), end]],
  [
    "IDAT の途中にテキスト",
    [
      palette,
      compressed([0, 0, 1]),
      chunk("tEXt", Buffer.from("Title\0Example")),
      compressed([0, 0, 1]),
      end,
    ],
  ],
  [
    "IEND に余分なデータ",
    [palette, compressed([0, 0, 1]), chunk("IEND", Buffer.alloc(1))],
  ],
  [
    "必須チャンクが未知",
    [palette, chunk("TEST", Buffer.alloc(0)), compressed([0, 0, 1]), end],
  ],
  [
    "アニメーション",
    [
      palette,
      chunk("acTL", Buffer.from([0, 0, 0, 1, 0, 0, 0, 0])),
      compressed([0, 0, 1]),
      end,
    ],
  ],
  ["IEND なし", [palette, compressed([0, 0, 1])]],
  ["二重ヘッダー", [pngHeader(), palette, compressed([0, 0, 1]), end]],
])("%s の PNG は保存しない", async (_label, chunks) => {
  const png = Buffer.concat([signature, pngHeader(), ...chunks]);
  expect(await validateScreenshotPng(png)).toEqual({ status: "invalid" });
});

it.each([
  ["幅 0", { width: 0 }, "invalid"],
  ["高さ 0", { height: 0 }, "invalid"],
  ["高さが上限超過", { height: 100_000 }, "tooLarge"],
  ["幅が上限超過", { width: 100_000 }, "tooLarge"],
  ["色形式が不明", { color: 5 }, "invalid"],
  ["深度が不明", { depth: 3 }, "invalid"],
  ["16ビットのインデックス色", { depth: 16 }, "invalid"],
  ["4ビットの RGB", { depth: 4, color: 2 }, "invalid"],
  ["インタレース方式が不明", { interlace: 2 }, "invalid"],
] as const)(
  "%s は圧縮データが有効でも保存しない",
  async (_label, options, status) => {
    const png = Buffer.concat([
      signature,
      pngHeader(options),
      palette,
      compressed([0, 0, 1]),
      end,
    ]);
    expect(await validateScreenshotPng(png)).toEqual({ status });
  },
);
