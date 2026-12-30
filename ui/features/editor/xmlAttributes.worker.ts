import type { XmlAttributeRequest } from "./xmlAttributeRequest.ts";
import { analyzeXmlAttributes } from "./xmlAttributes.ts";

self.onmessage = ({ data }: MessageEvent<XmlAttributeRequest>) => {
  self.postMessage(analyzeXmlAttributes(data));
};
