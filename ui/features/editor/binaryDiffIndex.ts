export const pageBytes = 128;

export type BinaryIndex = {
  differentBytes: number;
  firstDifference: number | null;
  changedPages: Uint32Array;
};

export function indexBytes(left: Uint8Array, right: Uint8Array): BinaryIndex {
  const length = Math.max(left.length, right.length);
  const pages = new Uint32Array(Math.ceil(length / pageBytes));
  let changedPageCount = 0;
  let differentBytes = 0;
  let firstDifference: number | null = null;

  for (let page = 0; page < pages.length; page++) {
    const pageStart = page * pageBytes;
    const pageEnd = Math.min(pageStart + pageBytes, length);
    const previousCount = differentBytes;
    for (let offset = pageStart; offset < pageEnd; offset++) {
      if (left[offset] !== right[offset]) {
        firstDifference ??= offset;
        differentBytes++;
      }
    }
    if (differentBytes > previousCount) pages[changedPageCount++] = page;
  }

  return {
    differentBytes,
    firstDifference,
    changedPages: pages.slice(0, changedPageCount),
  };
}
