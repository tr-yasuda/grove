import type JSZip from "jszip";
import { crc32 } from "../../shared/crc32.ts";

const MAX_ZIP_ENTRIES = 256;
const ZIP_DIRECTORY_END = 0x06054b50;
const ZIP_DIRECTORY_ENTRY = 0x02014b50;
const ZIP_DIRECTORY_SIGNATURE = 0x05054b50;
const ZIP64_DIRECTORY_END = 0x06064b50;
const ZIP64_DIRECTORY_LOCATOR = 0x07064b50;

export function zipChecksums(bytes: ArrayBuffer) {
  const zip = new DataView(bytes);
  const endRecordBytes = 22;
  const maxCommentBytes = 0xffff;
  const earliestEnd = Math.max(
    0,
    bytes.byteLength - endRecordBytes - maxCommentBytes,
  );
  let end = bytes.byteLength - endRecordBytes;
  while (end >= earliestEnd) {
    if (zip.getUint32(end, true) === ZIP_DIRECTORY_END) break;
    end--;
  }
  if (
    end < earliestEnd ||
    end + endRecordBytes + zip.getUint16(end + 20, true) !== bytes.byteLength
  ) {
    throw new Error();
  }

  let recordEnd = end;
  let entryCount = zip.getUint16(end + 10, true);
  let directoryBytes = zip.getUint32(end + 12, true);
  let directoryOffset = zip.getUint32(end + 16, true);
  if (
    zip.getUint16(end + 4, true) !== 0 ||
    zip.getUint16(end + 6, true) !== 0
  ) {
    throw new Error();
  }
  if (
    entryCount === 0xffff ||
    directoryBytes === 0xffffffff ||
    directoryOffset === 0xffffffff
  ) {
    const locator = end - 20;
    const record = locator - 56;
    // JSZip 3.10.2 は ZIP64 の拡張データ領域を含む終端レコードを読み終えられない。
    if (
      record < 0 ||
      zip.getUint32(locator, true) !== ZIP64_DIRECTORY_LOCATOR ||
      zip.getUint32(locator + 4, true) !== 0 ||
      zip.getBigUint64(locator + 8, true) !== BigInt(record) ||
      zip.getUint32(locator + 16, true) !== 1 ||
      zip.getUint32(record, true) !== ZIP64_DIRECTORY_END ||
      zip.getBigUint64(record + 4, true) !== 44n ||
      zip.getUint32(record + 16, true) !== 0 ||
      zip.getUint32(record + 20, true) !== 0
    )
      throw new Error();
    if (
      zip.getBigUint64(record + 24, true) !==
      zip.getBigUint64(record + 32, true)
    ) {
      throw new Error();
    }
    recordEnd = record;
    entryCount = Number(zip.getBigUint64(record + 32, true));
    directoryBytes = Number(zip.getBigUint64(record + 40, true));
    directoryOffset = Number(zip.getBigUint64(record + 48, true));
  } else if (zip.getUint16(end + 8, true) !== entryCount) {
    throw new Error();
  }

  if (entryCount > MAX_ZIP_ENTRIES) throw new RangeError();
  if (directoryOffset + directoryBytes !== recordEnd) throw new Error();
  const checksums = new Map<string, number>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let entry = directoryOffset;
  const entryHeaderBytes = 46;
  // JSZip は宣言された件数を超えて連続するヘッダーを読む。
  for (let count = 0; count < entryCount; count++) {
    if (
      entry + entryHeaderBytes > recordEnd ||
      zip.getUint32(entry, true) !== ZIP_DIRECTORY_ENTRY
    ) {
      throw new Error();
    }
    const nameLength = zip.getUint16(entry + 28, true);
    const name = decoder.decode(
      new Uint8Array(bytes, entry + entryHeaderBytes, nameLength),
    );
    if (checksums.has(name)) throw new Error();
    checksums.set(name, zip.getUint32(entry + 16, true));
    entry +=
      entryHeaderBytes +
      zip.getUint16(entry + 28, true) +
      zip.getUint16(entry + 30, true) +
      zip.getUint16(entry + 32, true);
  }
  if (
    entry + 6 <= recordEnd &&
    zip.getUint32(entry, true) === ZIP_DIRECTORY_SIGNATURE
  )
    entry += 6 + zip.getUint16(entry + 4, true);
  if (entry !== recordEnd) throw new Error();
  return checksums;
}

export function readPart(
  part: JSZip.JSZipObject,
  maxBytes: number,
  checksum: number,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    // JSZip 3.10.2 の型宣言には公開 API の internalStream が含まれていない。
    const entry = part as JSZip.JSZipObject & {
      internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
    };
    const stream = entry.internalStream("uint8array");
    const chunks: Uint8Array[] = [];
    let byteLength = 0;
    stream
      .on("data", (chunk) => {
        if (byteLength > maxBytes) return;
        byteLength += chunk.byteLength;
        if (byteLength > maxBytes) {
          stream.pause();
          chunks.length = 0;
          reject(new RangeError());
          return;
        }
        chunks.push(chunk);
      })
      .on("error", () => reject(new Error()))
      .on("end", () => {
        if (byteLength > maxBytes) return;
        const data = new Uint8Array(byteLength);
        let offset = 0;
        for (const chunk of chunks) {
          data.set(chunk, offset);
          offset += chunk.byteLength;
        }
        if (crc32(data) !== checksum) reject(new Error());
        else resolve(data);
      })
      .resume();
  });
}
