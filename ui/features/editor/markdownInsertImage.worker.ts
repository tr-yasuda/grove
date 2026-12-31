import {
  markdownImageEdit,
  type ImageInsertion,
} from "./markdownInsertImage.ts";
export type ImageReply =
  | { edit: ReturnType<typeof markdownImageEdit> }
  | { issue: string };
self.onmessage = ({ data }: MessageEvent<ImageInsertion>) => {
  try {
    self.postMessage({ edit: markdownImageEdit(data) } satisfies ImageReply);
  } catch (error) {
    self.postMessage({
      issue: error instanceof Error ? error.message : "structure",
    } satisfies ImageReply);
  }
};
