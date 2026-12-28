import { Buffer } from "node:buffer";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, test, vi } from "vitest";
import { embeddedPng, NOTEBOOK_IMAGE_BUDGET } from "./notebookPng.ts";
import { MAX_NOTEBOOK_CHARS, parseNotebook } from "./notebook.ts";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNovrEYAAPgAf9DKU+sAAAAAElFTkSuQmCC";

function notebook(cells: unknown[], nbformat = 4) {
  return JSON.stringify({ nbformat, nbformat_minor: 4, cells });
}

function code(source: unknown, ...outputs: unknown[]) {
  return { cell_type: "code", source, outputs };
}

function display(data: Record<string, unknown>) {
  return { output_type: "display_data", data };
}

function parseOutput(...outputs: unknown[]) {
  const parsed = parseNotebook(notebook([code("", ...outputs)]));
  if (parsed.status !== "ready") throw new Error(parsed.status);
  return parsed.cells[0].outputs;
}

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4, "ascii");
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function pngHeader(width: number, height: number, format = [8, 2, 0, 0, 0]) {
  const header = Buffer.from(png, "base64").subarray(16, 29);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set(format, 8);
  return chunk("IHDR", header);
}

function pngWithChunks(header: Buffer, ...chunks: Buffer[]) {
  const signature = Buffer.from(png, "base64").subarray(0, 8);
  return Buffer.concat([
    signature,
    header,
    ...chunks,
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

function pngWithSize(width: number, height: number) {
  const scanlines = Buffer.alloc(
    Math.max(1, height) * (Math.max(1, width) * 3 + 1),
  );
  return pngWithChunks(
    pngHeader(width, height),
    chunk("IDAT", deflateSync(scanlines)),
  );
}

describe("ノートブックのプレビュー", () => {
  test("旧 v4 のセル順と行配列を保ち、認識できないセルと壊れたソースを区別する", () => {
    expect(
      parseNotebook(
        notebook([
          { cell_type: "markdown", source: ["alpha\n", "beta"] },
          code("gamma"),
          { cell_type: "raw", source: ["delta"] },
          { cell_type: "future", source: "skip" },
          code([42]),
        ]),
      ),
    ).toEqual({
      status: "ready",
      cellsOmitted: false,
      cells: [
        {
          kind: "markdown",
          source: { text: "alpha\nbeta", truncated: false },
          outputs: [],
          outputsOmitted: false,
        },
        {
          kind: "code",
          source: { text: "gamma", truncated: false },
          outputs: [],
          outputsOmitted: false,
        },
        {
          kind: "raw",
          source: { text: "delta", truncated: false },
          outputs: [],
          outputsOmitted: false,
        },
        {
          kind: "unsupported",
          source: undefined,
          outputs: [],
          outputsOmitted: false,
        },
        { kind: "code", source: undefined, outputs: [], outputsOmitted: false },
      ],
    });
  });

  test("壊れた JSON、対応していない版、本文の容量超過を区別する", () => {
    expect(parseNotebook("{")).toEqual({ status: "invalid" });
    expect(parseNotebook("[]")).toEqual({ status: "invalid" });
    expect(parseNotebook("{}")).toEqual({ status: "invalid" });
    expect(parseNotebook('{"nbformat":3,"worksheets":[]}')).toEqual({
      status: "unsupported",
    });
    expect(parseNotebook('{"nbformat":4,"cells":{}}')).toEqual({
      status: "invalid",
    });
    expect(parseNotebook(" ".repeat(MAX_NOTEBOOK_CHARS + 1))).toEqual({
      status: "too-large",
    });
    expect(parseNotebook(notebook([]))).toEqual({
      status: "ready",
      cells: [],
      cellsOmitted: false,
    });
  });

  test("標準出力・標準エラー・例外・表示結果の順序と内容を保つ", () => {
    expect(
      parseOutput(
        { output_type: "stream", name: "stdout", text: ["one\n", "two"] },
        { output_type: "stream", name: "stderr", text: "warning" },
        {
          output_type: "error",
          ename: "ValueError",
          evalue: "negative",
          traceback: ["frame one", "frame two"],
        },
        {
          output_type: "error",
          ename: "ValueError",
          evalue: "negative",
          traceback: [],
        },
        { output_type: "execute_result", data: { "text/plain": ["result "] } },
        display({
          "text/html": "<script>never run</script>",
          "text/plain": "safe alternative",
        }),
        { output_type: "stream", name: "another-stream", text: "unknown" },
        { output_type: "future", data: { "text/plain": "unknown" } },
        display({ "image/svg+xml": "<svg/>" }),
        display({ "text/html": "<img src='https://example.invalid/no'>" }),
        display({}),
        null,
      ),
    ).toEqual([
      { kind: "stdout", text: { text: "one\ntwo", truncated: false } },
      { kind: "stderr", text: { text: "warning", truncated: false } },
      {
        kind: "error",
        text: { text: "frame one\nframe two", truncated: false },
      },
      {
        kind: "error",
        text: { text: "ValueError: negative", truncated: false },
      },
      { kind: "text", text: { text: "result ", truncated: false } },
      { kind: "text", text: { text: "safe alternative", truncated: false } },
      { kind: "unsupported" },
      { kind: "unsupported" },
      { kind: "unsupported" },
      { kind: "unsupported" },
      { kind: "unsupported" },
      { kind: "unsupported" },
    ]);
  });

  test("残り容量と同じ PNG を表示し、同じ Base64 長でも 1 バイト超えれば拒否する", () => {
    const bytes = Buffer.from(png, "base64").length;
    expect(embeddedPng(png, { bytes, pixels: 1 })).toEqual({
      source: "data:image/png;base64," + png,
      bytes,
      pixels: 1,
    });
    expect(embeddedPng(png, { bytes: bytes - 1, pixels: 1 })).toBeUndefined();
    expect(embeddedPng(png, { bytes, pixels: 0 })).toBeUndefined();
    expect(embeddedPng(png, { bytes: 0, pixels: 1 })).toBeUndefined();
  });

  test("残り容量を明らかに超える画像はデコード前に拒否する", () => {
    const decode = vi.spyOn(globalThis, "atob");
    try {
      expect(embeddedPng(png, { bytes: 12, pixels: 1 })).toBeUndefined();
      expect(decode).not.toHaveBeenCalled();
    } finally {
      decode.mockRestore();
    }
  });

  test("累積上限に余裕があっても 1 枚あたり 400 万画素を超えれば拒否する", () => {
    expect(
      embeddedPng(pngWithSize(2000, 2001), NOTEBOOK_IMAGE_BUDGET),
    ).toBeUndefined();
  });

  test("署名、先頭と終端のチャンク、アニメーション制御を個別に検査する", () => {
    const bytes = Buffer.from(png, "base64");
    const signature = bytes.subarray(0, 8);
    const header = bytes.subarray(16, 29);
    const data = bytes.subarray(33, -12);
    const empty = Buffer.alloc(0);
    const wrongSignature = Buffer.from(bytes);
    wrongSignature[0] = 0;
    const oversizedChunk = Buffer.from(bytes);
    oversizedChunk.writeUInt32BE(bytes.length + 1, 33);
    for (const invalid of [
      "a",
      png + "\f",
      "\f" + png,
      wrongSignature.toString("base64"),
      oversizedChunk.toString("base64"),
      signature.toString("base64"),
      bytes.subarray(0, 16).toString("base64"),
      bytes.subarray(0, -1).toString("base64"),
      bytes.subarray(0, -12).toString("base64"),
      pngWithChunks(chunk("tEXt", header), data),
      pngWithChunks(
        chunk("IHDR", Buffer.concat([header, Buffer.alloc(1)])),
        data,
      ),
      pngWithChunks(pngHeader(1, 1), chunk("fcTL", empty), data),
      pngWithChunks(pngHeader(1, 1), chunk("fdAT", empty), data),
      Buffer.concat([
        bytes.subarray(0, -12),
        chunk("IEND", Buffer.alloc(1)),
      ]).toString("base64"),
      Buffer.concat([bytes, Buffer.alloc(1)]).toString("base64"),
    ]) {
      expect(
        embeddedPng(invalid, NOTEBOOK_IMAGE_BUDGET),
        invalid,
      ).toBeUndefined();
    }
  });

  test("PNG は IHDR の寸法を使い、壊れた値と累積寸法超過では画像を渡さない", () => {
    expect(
      parseOutput(
        display({
          "image/png": [png.slice(0, 40) + "\n", png.slice(40)],
          "text/plain": "PNG alternative",
        }),
        display({ "image/png": pngWithSize(2000, 2000) }),
        display({ "image/png": pngWithSize(2000, 2000) }),
        display({ "image/png": png }),
        display({ "image/png": pngWithSize(4000, 1001) }),
        display({ "image/png": pngWithSize(0, 1) }),
        display({ "image/png": "data:image/svg+xml;base64,PHN2Zz4=" }),
        display({ "image/png": "a".repeat(1_000_004) }),
        display({ "image/png": 7, "text/plain": "fallback" }),
      ),
    ).toEqual([
      {
        kind: "png",
        source: "data:image/png;base64," + png,
        fallback: { text: "PNG alternative", truncated: false },
      },
      {
        kind: "png",
        source: "data:image/png;base64," + pngWithSize(2000, 2000),
      },
      { kind: "image-unavailable" },
      { kind: "png", source: "data:image/png;base64," + png },
      { kind: "image-unavailable" },
      { kind: "image-unavailable" },
      { kind: "image-unavailable" },
      { kind: "image-unavailable" },
      { kind: "text", text: { text: "fallback", truncated: false } },
    ]);
  });

  test("PNG の累積バイト数とアニメーションのチャンクを検査する", () => {
    function withChunk(type: string, data: Buffer) {
      const bytes = Buffer.from(png, "base64");
      return Buffer.concat([
        bytes.subarray(0, 33),
        chunk(type, data),
        bytes.subarray(33),
      ]).toString("base64");
    }

    const large = withChunk(
      "tEXt",
      Buffer.from("note\0" + "x".repeat(399_995)),
    );
    const animated = withChunk("acTL", Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]));
    expect(
      parseOutput(
        display({ "image/png": large }),
        display({ "image/png": large }),
        display({ "image/png": animated }),
        display({ "image/png": png }),
      ),
    ).toEqual([
      { kind: "png", source: "data:image/png;base64," + large },
      { kind: "image-unavailable" },
      { kind: "image-unavailable" },
      { kind: "png", source: "data:image/png;base64," + png },
    ]);
  });

  test("破損したチャンクや画像データを欠く PNG は後に続く画像の予算を使わない", () => {
    const missingData = pngWithChunks(pngHeader(2000, 2000));
    const validBytes = Buffer.from(png, "base64");
    const compressed = validBytes.subarray(41, -16);
    const separatedData = pngWithChunks(
      pngHeader(2000, 2000),
      chunk("IDAT", compressed.subarray(0, 2)),
      chunk("tEXt", Buffer.from("note\0separator")),
      chunk("IDAT", compressed.subarray(2)),
    );
    const wrongCrc = Buffer.from(pngWithSize(2000, 2000), "base64");
    wrongCrc[29] ^= 1;
    expect(
      parseOutput(
        display({ "image/png": missingData }),
        display({ "image/png": separatedData }),
        display({ "image/png": wrongCrc.toString("base64") }),
        display({ "image/png": png }),
      ),
    ).toEqual([
      { kind: "image-unavailable" },
      { kind: "image-unavailable" },
      { kind: "image-unavailable" },
      { kind: "png", source: "data:image/png;base64," + png },
    ]);
  });

  test("PNG の名前だけでは画像と認めず、署名と先頭の IHDR を照合する", () => {
    const duplicateHeader = pngWithChunks(
      pngHeader(1, 1),
      pngHeader(1, 1),
      chunk("IDAT", deflateSync(Buffer.alloc(4))),
    );
    const incompleteHeader = Buffer.from(png, "base64")
      .subarray(0, 29)
      .toString("base64");
    const jpeg = "//8A332A";
    expect(
      parseOutput(
        display({ "image/png": duplicateHeader }),
        display({ "image/png": incompleteHeader }),
        display({ "image/png": jpeg }),
        { output_type: "error", traceback: [4] },
      ),
    ).toEqual([
      { kind: "image-unavailable" },
      { kind: "image-unavailable" },
      { kind: "image-unavailable" },
      { kind: "unsupported" },
    ]);
  });

  test("IHDR の形式が不正な画像は表示予算を消費しない", () => {
    const invalidFormats = [
      [0, 2, 0, 0, 0],
      [4, 2, 0, 0, 0],
      [16, 3, 0, 0, 0],
      [8, 1, 0, 0, 0],
      [8, 2, 1, 0, 0],
      [8, 2, 0, 1, 0],
      [8, 2, 0, 0, 2],
    ];
    const invalidImages = invalidFormats.map((format) =>
      display({
        "image/png": pngWithChunks(
          pngHeader(2000, 2000, format),
          chunk("IDAT", deflateSync(Buffer.alloc(4))),
        ),
      }),
    );
    const validImage = pngWithSize(2000, 2000);
    expect(
      parseOutput(...invalidImages, display({ "image/png": validImage })),
    ).toEqual([
      ...invalidFormats.map(() => ({ kind: "image-unavailable" })),
      { kind: "png", source: "data:image/png;base64," + validImage },
    ]);
  });

  test("標準の色タイプとビット深度を通常方式・Adam7 の両方で受け付ける", () => {
    const formats = [
      { color: 0, depths: [1, 2, 4, 8, 16], channels: 1 },
      { color: 2, depths: [8, 16], channels: 3 },
      { color: 3, depths: [1, 2, 4, 8], channels: 1 },
      { color: 4, depths: [8, 16], channels: 2 },
      { color: 6, depths: [8, 16], channels: 4 },
    ];
    const images = formats.flatMap(({ color, depths, channels }) =>
      depths.flatMap((depth) =>
        [0, 1].map((interlace) =>
          pngWithChunks(
            pngHeader(1, 1, [depth, color, 0, 0, interlace]),
            ...(color === 3 ? [chunk("PLTE", Buffer.alloc(3))] : []),
            chunk(
              "IDAT",
              deflateSync(Buffer.alloc(1 + Math.ceil((depth * channels) / 8))),
            ),
          ),
        ),
      ),
    );
    expect(
      parseOutput(...images.map((image) => display({ "image/png": image }))),
    ).toEqual(
      images.map((image) => ({
        kind: "png",
        source: "data:image/png;base64," + image,
      })),
    );
  });

  test("本文と出力の省略位置で補助文字を分断しない", () => {
    const crossesLimit = "x".repeat(11_999) + "𠮷";
    const fitsAtLimit = "x".repeat(11_998) + "𠮷";
    const parsed = parseNotebook(
      notebook([
        code(crossesLimit, {
          output_type: "stream",
          name: "stdout",
          text: crossesLimit,
        }),
        code(fitsAtLimit + "x"),
      ]),
    );
    if (parsed.status !== "ready") throw new Error(parsed.status);
    expect(parsed.cells[0].source).toEqual({
      text: "x".repeat(11_999),
      truncated: true,
    });
    expect(parsed.cells[0].outputs).toEqual([
      { kind: "stdout", text: parsed.cells[0].source },
    ]);
    expect(parsed.cells[1].source).toEqual({
      text: fitsAtLimit,
      truncated: true,
    });
  });

  test("セル、出力、長文を表示上限で切り、続きがあると知らせる", () => {
    const long = "x".repeat(12_001);
    const out = { output_type: "stream", name: "stdout", text: long };
    const parsed = parseNotebook(
      notebook([
        code(long, out),
        code("", ...Array.from({ length: 201 }, () => display({}))),
        ...Array.from({ length: 199 }, () => code("")),
      ]),
    );
    if (parsed.status !== "ready") throw new Error(parsed.status);
    expect(parsed.cellsOmitted).toBe(true);
    expect(parsed.cells.length).toBe(200);
    const [first, second] = parsed.cells;
    expect(first.source).toEqual({ text: long.slice(0, -1), truncated: true });
    expect(first.outputs).toEqual([{ kind: "stdout", text: first.source }]);
    expect(first.outputsOmitted).toBe(false);
    expect(second.outputs.length).toBe(199);
    expect(second.outputsOmitted).toBe(true);
  });
});
