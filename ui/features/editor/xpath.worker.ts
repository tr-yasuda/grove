import { evaluateXml } from "./xpath.ts";
import type { XPathQuery } from "./xpathQuery.ts";

self.onmessage = async (event: MessageEvent<XPathQuery>) => {
  self.postMessage(await evaluateXml(event.data));
};
