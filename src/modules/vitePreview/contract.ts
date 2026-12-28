export type VitePreviewPhase =
  | "idle"
  | "starting"
  | "ready"
  | "stopping"
  | "finished";
export type VitePreviewEvent = "start" | "ready" | "stop" | "closed";

export function advanceVitePreview(
  phase: VitePreviewPhase,
  event: VitePreviewEvent,
  current: boolean,
): VitePreviewPhase {
  if (!current) return phase;
  if (event === "start" && (phase === "idle" || phase === "finished"))
    return "starting";
  if (event === "ready" && phase === "starting") return "ready";
  if (event === "stop" && (phase === "starting" || phase === "ready"))
    return "stopping";
  if (event === "closed" && phase === "stopping") return "finished";
  return phase;
}

export type VitePreviewFailure =
  | "unsupported"
  | "unavailable"
  | "viteVersion"
  | "changed"
  | "busy"
  | "startup"
  | "exited"
  | "renderer"
  | "cleanup";

export type VitePreviewApproval = {
  kind: "ready";
  token: string;
  cwd: string;
  vite: string;
  node: string;
};

export type VitePreviewStatus = {
  id: string;
  phase: VitePreviewPhase;
  page?: "loading" | "shown" | "failed";
  exceptions: number;
  httpErrors: number;
  lastHttpStatus?: number;
  failure?: VitePreviewFailure;
};

export type VitePreviewApi = {
  prepareVitePreview: (
    session: string,
  ) => Promise<VitePreviewApproval | { kind: VitePreviewFailure }>;
  cancelVitePreviewApproval: (session: string, token: string) => void;
  startVitePreview: (
    session: string,
    token: string,
  ) => VitePreviewStatus | { kind: VitePreviewFailure };
  vitePreviewStatus: (session: string) => VitePreviewStatus | undefined;
  reloadVitePreview: (session: string, run: string) => boolean;
  stopVitePreview: (session: string, run: string) => void;
};
