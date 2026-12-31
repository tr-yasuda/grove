const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++)
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length) {
  let crc = 0xffffffff;
  for (let offset = start; offset < end; offset++)
    crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[offset]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}
