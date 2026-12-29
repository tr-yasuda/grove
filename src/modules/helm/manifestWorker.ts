import { parentPort, workerData } from "node:worker_threads";
import type { HelmResourceChange, HelmReviewResult } from "./contract.ts";
import type { HelmManifestComparison } from "./manifestComparison.ts";
import { changesBetweenHelmResources, helmResources } from "./resources.ts";

const MAX_REPLY_RESOURCES = 300;
const MAX_REPLY_JSON_BYTES = 128 * 1024;

function compare({
  manifests,
  matchingInputs,
}: HelmManifestComparison): HelmReviewResult {
  const before = helmResources(manifests.base[0]);
  if (before.kind !== "resources") return { kind: before.kind, side: "base" };
  const after = helmResources(manifests.workspace[0]);
  if (after.kind !== "resources")
    return { kind: after.kind, side: "workspace" };
  for (const [side, original] of [
    ["base", before],
    ["workspace", after],
  ] as const) {
    const repeated = helmResources(manifests[side][1]);
    if (repeated.kind !== "resources") return { kind: repeated.kind, side };
    if (
      !changesBetweenHelmResources(
        original.resources,
        repeated.resources,
      ).next().done
    )
      return { kind: "unstable", side };
  }
  const resources: HelmResourceChange[] = [];
  let replyBytes = Buffer.byteLength(
    JSON.stringify({ kind: "compared", resources }),
  );
  for (const resource of changesBetweenHelmResources(
    before.resources,
    after.resources,
  )) {
    if (matchingInputs) return { kind: "unstable", side: "workspace" };
    replyBytes +=
      Buffer.byteLength(JSON.stringify(resource)) +
      Number(resources.length > 0);
    if (
      resources.length === MAX_REPLY_RESOURCES ||
      replyBytes > MAX_REPLY_JSON_BYTES
    )
      return { kind: "limited" };
    resources.push(resource);
  }
  return { kind: "compared", resources };
}

parentPort?.postMessage(compare(workerData as HelmManifestComparison));
