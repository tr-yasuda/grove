import { z } from "zod";
import { validatePath } from "../git/validation.ts";

const checkoutPath = z
  .string()
  .max(1024)
  .refine((path) => {
    try {
      validatePath(path);
      return !path.includes("\\");
    } catch {
      return false;
    }
  });

const releaseName =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const namespaceName = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

export const helmReviewRequest = z.strictObject({
  chart: checkoutPath.refine((path) => path.split("/").at(-1) === "Chart.yaml"),
  release: z.string().max(53).regex(releaseName),
  namespace: z.string().max(63).regex(namespaceName),
  values: z.array(checkoutPath).max(16),
});

export type HelmReviewRequest = z.infer<typeof helmReviewRequest>;

export type HelmResourceIdentity = {
  group: string;
  kind: string;
  namespace: string | null;
  name: string;
};

export type HelmResourceChange = HelmResourceIdentity & {
  change: "added" | "removed" | "changed";
};

export type HelmReviewSide = "base" | "workspace";

export type HelmReviewResult =
  | { kind: "compared"; resources: HelmResourceChange[] }
  | { kind: "unavailable" | "cancelled" | "limited" | "busy" }
  | {
      kind:
        | "chartMissing"
        | "valuesMissing"
        | "unsafeInput"
        | "inputsChanged"
        | "missingDependencies"
        | "renderFailed"
        | "invalidManifest"
        | "duplicateResource"
        | "unstable";
      side: HelmReviewSide;
    };
