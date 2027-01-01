import { readYamlAnchors } from "./yamlAnchors.ts";

self.onmessage = ({ data }: MessageEvent<string>) => {
  self.postMessage(readYamlAnchors(data));
};
