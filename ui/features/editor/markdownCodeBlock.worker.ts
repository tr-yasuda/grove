import { planMarkdownCodeBlock } from "./markdownCodeBlock.ts";
import type { CodeBlockRequest } from "./markdownCodeBlockRequest.ts";
self.onmessage = ({ data }: MessageEvent<CodeBlockRequest>) =>
  self.postMessage(planMarkdownCodeBlock(data));
