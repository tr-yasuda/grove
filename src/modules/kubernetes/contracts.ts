import { z } from "zod";

const dnsLabelPattern = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?![\s\S])/;
export const kubernetesDnsLabel = z.string().max(63).regex(dnsLabelPattern);
const podName = z
  .string()
  .max(253)
  .refine((name) =>
    name.split(".").every((label) => dnsLabelPattern.test(label)),
  );

export const kubernetesTarget = z
  .object({
    server: z.string().max(2_048),
    namespace: kubernetesDnsLabel,
    pod: podName,
    token: z
      .string()
      .max(16_384)
      .regex(/^(?:[A-Za-z0-9._~+/-]+=*)?(?![\s\S])/),
    ca: z.string().max(65_536),
  })
  .strict();
export type KubernetesTarget = z.infer<typeof kubernetesTarget>;
export const kubernetesLogSelection = z
  .object({
    uid: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9._-]+(?![\s\S])/),
    container: kubernetesDnsLabel,
    kind: z.enum(["default", "previous"]),
  })
  .strict();
export type KubernetesLogSelection = z.infer<typeof kubernetesLogSelection>;

export type KubernetesApproval = {
  sessionName: string;
  worktree: string;
  server: string;
  namespace: string;
  pod: string;
  auth: "bearer" | "anonymous";
  trust: "custom" | "default";
  log?: KubernetesLogSelection;
};
export type ApproveKubernetes = (
  approval: KubernetesApproval,
  signal: AbortSignal,
) => Promise<boolean>;

export const kubernetesErrorCodes = [
  "target",
  "certificate",
  "inactive",
  "denied",
  "cancelled",
  "timeout",
  "connection",
  "redirect",
  "authentication",
  "permission",
  "missing",
  "unavailable",
  "http",
  "response",
  "logResponse",
  "changed",
  "container",
  "busy",
] as const;
export type KubernetesErrorCode = (typeof kubernetesErrorCodes)[number];
export type KubernetesResult<T> =
  | { kind: "success"; value: T }
  | { kind: KubernetesErrorCode };
export class KubernetesError extends Error {
  readonly code: KubernetesErrorCode;
  constructor(code: KubernetesErrorCode) {
    super(code);
    this.code = code;
  }
}
