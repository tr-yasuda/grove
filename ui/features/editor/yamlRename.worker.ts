import { planYamlRename } from "./yamlRename.ts";
import type { YamlRenameRequest } from "./yamlRenameRequest.ts";
self.onmessage = ({ data }: MessageEvent<YamlRenameRequest>) =>
  self.postMessage(planYamlRename(data));
