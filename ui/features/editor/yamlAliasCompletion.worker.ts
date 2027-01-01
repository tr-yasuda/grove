import {
  completeYamlAlias,
  type YamlAliasCompletionRequest,
} from "./yamlAliasCompletion.ts";

self.onmessage = ({ data }: MessageEvent<YamlAliasCompletionRequest>) => {
  self.postMessage(completeYamlAlias(data));
};
