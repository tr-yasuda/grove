import { createMermaid, MermaidError } from "mermaid";

const MAX_IMAGE_EDGE_PX = 8_192;
const MAX_IMAGE_AREA_PX = 4_194_304;

export type MermaidWorkerReply =
  | { kind: "svg"; svg: string; width: number }
  | { kind: "tooLarge" }
  | { kind: "failed" };

const mermaid = createMermaid();
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "stricter",
  imageLabels: false,
  theme: "dark",
  output: { cssVariables: false },
  limits: {
    maxSourceLength: 24_000,
    maxNodes: 500,
    maxEdges: 1_000,
    maxDepth: 16,
    maxOutputLength: 500_000,
    maxLayoutWork: 50_000,
  },
});

self.onmessage = async ({ data }: MessageEvent<string>) => {
  let reply: MermaidWorkerReply;
  try {
    const { svg, width, height } = await mermaid.render("grove-mermaid", data);
    // Mermaid's SVG length limit does not bound the size Chromium has to decode.
    const fits =
      Math.min(width, height) > 0 &&
      Math.max(width, height) <= MAX_IMAGE_EDGE_PX &&
      width * height <= MAX_IMAGE_AREA_PX;
    reply = fits ? { kind: "svg", svg, width } : { kind: "tooLarge" };
  } catch (error) {
    reply = {
      kind:
        error instanceof MermaidError && error.code === "LIMIT"
          ? "tooLarge"
          : "failed",
    };
  }
  self.postMessage(reply);
};
