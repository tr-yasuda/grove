import { indexBytes } from "./binaryDiffIndex.ts";

self.onmessage = ({
  data,
}: MessageEvent<{ left: Uint8Array; right: Uint8Array }>) => {
  self.postMessage(indexBytes(data.left, data.right));
};
