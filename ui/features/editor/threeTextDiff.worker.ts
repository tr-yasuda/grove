import { compareThreeTexts } from "./threeTextDiff.ts";

self.onmessage = ({
  data,
}: MessageEvent<readonly [string, string, string]>) => {
  try {
    self.postMessage(compareThreeTexts(data));
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    self.postMessage("limit");
  }
};
