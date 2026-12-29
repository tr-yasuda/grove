import { z } from "zod";
import {
  KubernetesError,
  kubernetesDnsLabel,
  type KubernetesTarget,
} from "./contracts.ts";

const container = z.object({ name: kubernetesDnsLabel });
const state = z.object({ reason: z.string().max(128).optional() });
const containerStatus = z.object({
  name: container.shape.name,
  ready: z.boolean(),
  restartCount: z.int().nonnegative(),
  containerID: z.string().max(512).optional(),
  lastState: z
    .object({
      terminated: z
        .object({ containerID: z.string().max(512).optional() })
        .optional(),
    })
    .optional(),
  state: z
    .object({
      running: z.object({}).optional(),
      waiting: state.optional(),
      terminated: state.optional(),
    })
    .optional(),
});
const podResponse = z.object({
  kind: z.literal("Pod"),
  apiVersion: z.literal("v1"),
  metadata: z.object({
    namespace: z.string(),
    name: z.string(),
    uid: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9._-]+(?![\s\S])/),
  }),
  spec: z.object({
    containers: z.array(container).min(1),
    initContainers: z.array(container).optional(),
    ephemeralContainers: z.array(container).optional(),
  }),
  status: z
    .object({
      phase: z
        .enum(["Pending", "Running", "Succeeded", "Failed", "Unknown"])
        .optional(),
      containerStatuses: z.array(containerStatus).optional(),
      initContainerStatuses: z.array(containerStatus).optional(),
      ephemeralContainerStatuses: z.array(containerStatus).optional(),
    })
    .optional(),
});

function containersOfKind(
  containers: z.infer<typeof container>[] | undefined,
  statuses: z.infer<typeof containerStatus>[] | undefined,
  kind: "app" | "init" | "ephemeral",
) {
  const byName = new Map(statuses?.map((item) => [item.name, item]));
  return (containers ?? []).map(({ name }) => {
    const status = byName.get(name);
    const state = status?.state;
    return {
      name,
      kind,
      ready: status?.ready,
      restartCount: status?.restartCount,
      instanceId: status?.containerID,
      previousInstanceId: status?.lastState?.terminated?.containerID,
      state: state?.running
        ? "running"
        : state?.waiting
          ? "waiting"
          : state?.terminated
            ? "terminated"
            : "unknown",
      reason: state?.waiting?.reason ?? state?.terminated?.reason,
    } as const;
  });
}

export function readPodStatus(
  body: Buffer,
  target: Pick<KubernetesTarget, "namespace" | "pod">,
) {
  let bodyValue: unknown;
  try {
    bodyValue = JSON.parse(body.toString("utf8"));
  } catch {
    throw new KubernetesError("response");
  }
  const parsed = podResponse.safeParse(bodyValue);
  if (!parsed.success) throw new KubernetesError("response");
  const { metadata, spec, status } = parsed.data;
  if (metadata.namespace !== target.namespace || metadata.name !== target.pod)
    throw new KubernetesError("response");
  return {
    uid: metadata.uid,
    phase: status?.phase ?? "Unknown",
    containers: [
      ...containersOfKind(spec.containers, status?.containerStatuses, "app"),
      ...containersOfKind(
        spec.initContainers,
        status?.initContainerStatuses,
        "init",
      ),
      ...containersOfKind(
        spec.ephemeralContainers,
        status?.ephemeralContainerStatuses,
        "ephemeral",
      ),
    ],
  };
}
export function publicPodStatus(pod: ReturnType<typeof readPodStatus>) {
  const containers = pod.containers.map(
    ({ name, kind, ready, restartCount, state, reason }) => ({
      name,
      kind,
      ready,
      restartCount,
      state,
      reason,
    }),
  );
  return { uid: pod.uid, phase: pod.phase, containers };
}
export type KubernetesPodStatus = ReturnType<typeof publicPodStatus>;
