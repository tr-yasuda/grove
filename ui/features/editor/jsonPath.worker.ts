import { evaluateJsonPath } from "./jsonPath.ts";
import type { JsonPathQuery } from "./jsonPathQuery.ts";

self.onmessage = ({ data }: MessageEvent<JsonPathQuery>) => {
  self.postMessage(evaluateJsonPath(data));
};
