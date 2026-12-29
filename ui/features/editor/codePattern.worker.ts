import { findCodePattern } from "./codePattern.ts";
import type { CodePatternQuery } from "./codePatternQuery.ts";

self.onmessage = ({ data }: MessageEvent<CodePatternQuery>) => {
  self.postMessage(findCodePattern(data));
};
