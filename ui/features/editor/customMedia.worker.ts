import { findCustomMediaDeclarations } from "./customMedia.ts";

export type CustomMediaSearch = { source: string; cursor: number };

self.onmessage = ({ data }: MessageEvent<CustomMediaSearch>) => {
  self.postMessage(findCustomMediaDeclarations(data.source, data.cursor));
};
