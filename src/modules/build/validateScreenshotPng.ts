import { Readable } from "node:stream";
import { createInflate, crc32 } from "node:zlib";
import {
  MAX_COMPARISON_PNG_PIXELS,
  MAX_COMPARISON_PNG_SIDE_PIXELS,
} from "./comparisonScreenshot.ts";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_HEADER_END = 33;
const PNG_CHUNK_OVERHEAD = 12;
const samplesByColor = new Map([
  [0, 1],
  [2, 3],
  [3, 1],
  [4, 2],
  [6, 4],
]);
// Each pass starts at (x,y) and samples every (dx,dy) pixels.
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

type Pass = { rows: number; pixelsPerRow: number; rowBytes: number };
type Palette = { entries: number; depth: number };

function paeth(left: number, above: number, diagonal: number) {
  const prediction = left + above - diagonal;
  const leftError = Math.abs(prediction - left);
  const aboveError = Math.abs(prediction - above);
  const diagonalError = Math.abs(prediction - diagonal);
  if (leftError <= aboveError && leftError <= diagonalError) return left;
  return aboveError <= diagonalError ? above : diagonal;
}

function validPaletteIndices(
  row: Buffer,
  previous: Buffer,
  pixels: number,
  palette: Palette,
) {
  const filter = row[0];
  for (let byte = 1; filter !== 0 && byte < row.length; byte++) {
    const left = byte > 1 ? row[byte - 1] : 0;
    const above = previous[byte];
    const diagonal = byte > 1 ? previous[byte - 1] : 0;
    let prediction = 0;
    switch (filter) {
      case 1:
        prediction = left;
        break;
      case 2:
        prediction = above;
        break;
      case 3:
        prediction = Math.floor((left + above) / 2);
        break;
      case 4:
        prediction = paeth(left, above, diagonal);
        break;
    }
    row[byte] = (row[byte] + prediction) & 0xff;
  }
  const mask = (1 << palette.depth) - 1;
  for (let pixel = 0; pixel < pixels; pixel++) {
    const bit = pixel * palette.depth;
    const color =
      (row[1 + Math.floor(bit / 8)] >> (8 - palette.depth - (bit % 8))) & mask;
    if (color >= palette.entries) return false;
  }
  return true;
}

async function validScanlines(
  chunks: Buffer[],
  passes: Pass[],
  palette?: Palette,
) {
  const inflate = createInflate();
  const compressed = Readable.from(chunks);
  try {
    let pass = 0;
    let row = 0;
    let remaining = 0;
    let currentRow: Buffer | undefined;
    let previousRow: Buffer | undefined;
    for await (const data of compressed.pipe(inflate)) {
      const bytes = data as Buffer;
      for (let offset = 0; offset < bytes.length;) {
        if (remaining === 0) {
          if (row === passes[pass]?.rows) {
            pass++;
            row = 0;
          }
          if (!passes[pass] || bytes[offset] > 4) return false;
          remaining = passes[pass].rowBytes;
          if (row === 0 && palette) {
            currentRow = Buffer.alloc(remaining);
            previousRow = Buffer.alloc(remaining);
          }
          row++;
        }
        const consumed = Math.min(remaining, bytes.length - offset);
        if (currentRow)
          bytes.copy(
            currentRow,
            currentRow.length - remaining,
            offset,
            offset + consumed,
          );
        offset += consumed;
        remaining -= consumed;
        if (remaining === 0 && palette && currentRow && previousRow) {
          if (
            !validPaletteIndices(
              currentRow,
              previousRow,
              passes[pass].pixelsPerRow,
              palette,
            )
          )
            return false;
          [currentRow, previousRow] = [previousRow, currentRow];
        }
      }
    }
    return (
      pass === passes.length - 1 && row === passes[pass].rows && remaining === 0
    );
  } catch {
    return false;
  } finally {
    compressed.destroy();
    inflate.destroy();
  }
}

export async function validateScreenshotPng(png: Buffer) {
  const invalid = { status: "invalid" } as const;
  if (
    png.length < PNG_HEADER_END ||
    !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ||
    png.readUInt32BE(8) !== 13 ||
    png.toString("ascii", 12, 16) !== "IHDR"
  )
    return invalid;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (!width || !height) return invalid;
  if (
    width > MAX_COMPARISON_PNG_SIDE_PIXELS ||
    height > MAX_COMPARISON_PNG_SIDE_PIXELS ||
    width * height > MAX_COMPARISON_PNG_PIXELS
  )
    return { status: "tooLarge" } as const;
  const depth = png[24],
    color = png[25],
    interlace = png[28];
  const samples = samplesByColor.get(color);
  if (
    !samples ||
    ![1, 2, 4, 8, 16].includes(depth) ||
    (color === 3 && depth === 16) ||
    (color !== 0 && color !== 3 && depth < 8) ||
    png[26] !== 0 ||
    png[27] !== 0 ||
    interlace > 1
  )
    return invalid;

  const compressed: Buffer[] = [];
  let paletteEntries = 0;
  let closedData = false;
  for (
    let offset = PNG_SIGNATURE.length;
    offset + PNG_CHUNK_OVERHEAD <= png.length;
  ) {
    const length = png.readUInt32BE(offset);
    const payload = offset + 8;
    const checksum = payload + length;
    const next = checksum + 4;
    if (
      next > png.length ||
      crc32(png.subarray(offset + 4, checksum)) !== png.readUInt32BE(checksum)
    )
      return invalid;
    const type = png.toString("latin1", offset + 4, payload);
    switch (type) {
      case "IHDR":
        if (offset !== PNG_SIGNATURE.length) return invalid;
        break;
      case "PLTE":
        if (
          paletteEntries > 0 ||
          compressed.length ||
          color === 0 ||
          color === 4 ||
          length < 3 ||
          length % 3 !== 0 ||
          length / 3 > (color === 3 ? 2 ** depth : 256)
        )
          return invalid;
        paletteEntries = length / 3;
        break;
      case "IDAT":
        if (closedData || (color === 3 && paletteEntries === 0)) return invalid;
        compressed.push(png.subarray(payload, checksum));
        break;
      case "IEND": {
        if (length !== 0 || next !== png.length || compressed.length === 0)
          return invalid;
        const passes: Pass[] = [];
        for (const [x, y, dx, dy] of interlace ? adam7 : [[0, 0, 1, 1]]) {
          if (width <= x || height <= y) continue;
          const pixelsPerRow = Math.ceil((width - x) / dx);
          const rowBytes = 1 + Math.ceil((pixelsPerRow * depth * samples) / 8);
          passes.push({
            rows: Math.ceil((height - y) / dy),
            pixelsPerRow,
            rowBytes,
          });
        }
        const palette =
          color === 3 && paletteEntries < 2 ** depth
            ? { entries: paletteEntries, depth }
            : undefined;
        return (await validScanlines(compressed, passes, palette))
          ? { status: "saved" as const, width, height, png }
          : invalid;
      }
      default:
        if (
          !/^[a-z][A-Za-z][A-Z][A-Za-z]$/.test(type) ||
          ["acTL", "fcTL", "fdAT"].includes(type)
        )
          return invalid;
        closedData ||= compressed.length > 0;
    }
    offset = next;
  }
  return invalid;
}
