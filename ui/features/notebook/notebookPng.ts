const MAX_IMAGE_PIXELS = 4_000_000;
const PNG_SIGNATURE = "\x89PNG\r\n\x1a\n";
const CHUNK_OVERHEAD_BYTES = 12;
const IHDR_PAYLOAD_BYTES = 13;
const pngBitDepthsByColorType = new Map([
  [0, [1, 2, 4, 8, 16]], // Greyscale
  [2, [8, 16]], // Truecolor
  [3, [1, 2, 4, 8]], // Indexed-color
  [4, [8, 16]], // Greyscale with alpha
  [6, [8, 16]], // Truecolor with alpha
]);

export const NOTEBOOK_IMAGE_BUDGET = {
  bytes: 750_000,
  pixels: 8_000_000,
};

const pngCrcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++)
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function chunkChecksum(bytes: Uint8Array, start: number, end: number) {
  let crc = 0xffffffff;
  for (let offset = start; offset < end; offset++)
    crc = (crc >>> 8) ^ pngCrcTable[(crc ^ bytes[offset]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

export function embeddedPng(
  value: string,
  budget: typeof NOTEBOOK_IMAGE_BUDGET,
) {
  const base64 = value.replace(/[\t\n\r ]/g, "");
  if (
    base64.length > Math.ceil(budget.bytes / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  )
    return;

  let decoded: string;
  try {
    decoded = atob(base64);
  } catch {
    return;
  }
  if (decoded.length > budget.bytes || !decoded.startsWith(PNG_SIGNATURE))
    return;
  const signatureBytes = PNG_SIGNATURE.length;
  const bytes = Uint8Array.from(decoded, (character) =>
    character.charCodeAt(0),
  );
  const header = new DataView(bytes.buffer);
  if (
    bytes.length < signatureBytes + IHDR_PAYLOAD_BYTES + CHUNK_OVERHEAD_BYTES ||
    header.getUint32(signatureBytes) !== IHDR_PAYLOAD_BYTES ||
    decoded.slice(signatureBytes + 4, signatureBytes + 8) !== "IHDR"
  )
    return;

  const imageHeader = signatureBytes + 8;
  const width = header.getUint32(imageHeader);
  const height = header.getUint32(imageHeader + 4);
  const bitDepth = header.getUint8(imageHeader + 8);
  const colorType = header.getUint8(imageHeader + 9);
  const compression = header.getUint8(imageHeader + 10);
  const filter = header.getUint8(imageHeader + 11);
  const interlace = header.getUint8(imageHeader + 12);
  if (
    !pngBitDepthsByColorType.get(colorType)?.includes(bitDepth) ||
    compression !== 0 ||
    filter !== 0 ||
    (interlace !== 0 && interlace !== 1)
  )
    return;
  const pixels = width * height;
  if (pixels === 0 || pixels > MAX_IMAGE_PIXELS || pixels > budget.pixels)
    return;

  let dataChunks: "before" | "inside" | "after" = "before";
  let dataBytes = 0;
  for (
    let offset = signatureBytes;
    offset + CHUNK_OVERHEAD_BYTES <= bytes.length;
  ) {
    const length = header.getUint32(offset);
    const type = decoded.slice(offset + 4, offset + 8);
    const checksumOffset = offset + 8 + length;
    const next = checksumOffset + 4;
    if (
      next > bytes.length ||
      chunkChecksum(bytes, offset + 4, checksumOffset) !==
        header.getUint32(checksumOffset)
    )
      return;
    // APNG can decode more frames than the IHDR canvas budget represents.
    if (type === "acTL" || type === "fcTL" || type === "fdAT") return;
    if (type === "IHDR" && offset !== signatureBytes) return;
    if (type === "IEND") {
      if (length !== 0 || next !== bytes.length || dataBytes === 0) return;
      return {
        source: "data:image/png;base64," + base64,
        bytes: bytes.length,
        pixels,
      };
    }
    if (type === "IDAT") {
      if (dataChunks === "after") return;
      dataChunks = "inside";
      dataBytes += length;
    } else if (dataChunks === "inside") {
      dataChunks = "after";
    }
    offset = next;
  }
}
