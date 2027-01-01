import { generateXPath, type GeneratedXPathRequest } from "./generatedXPath.ts";
import { evaluateXml } from "./xpath.ts";
import type { XPathQuery } from "./xpathQuery.ts";

self.onmessage = async ({
  data,
}: MessageEvent<XPathQuery | GeneratedXPathRequest>) => {
  self.postMessage(
    "cursor" in data ? generateXPath(data) : await evaluateXml(data),
  );
};
