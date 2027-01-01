import type { XmlEditRequest } from "./xmlEditRequest.ts";
import { analyzeXmlEdit } from "./xmlEditPlan.ts";

self.onmessage = ({ data }: MessageEvent<XmlEditRequest>) => {
  self.postMessage(analyzeXmlEdit(data));
};
