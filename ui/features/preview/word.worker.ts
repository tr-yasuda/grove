import { wordDocument } from "./wordDocument.ts";

self.onmessage = async (event: MessageEvent<string>) => {
  try {
    self.postMessage(await wordDocument(event.data));
  } catch {
    self.postMessage(null);
  }
};
