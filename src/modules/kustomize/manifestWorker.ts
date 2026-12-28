import { parentPort, workerData } from "node:worker_threads";
import { compareKustomizeManifests } from "./manifests.ts";

const { before, after }: { before: Uint8Array; after: Uint8Array } = workerData;
parentPort?.postMessage(
  compareKustomizeManifests(Buffer.from(before), Buffer.from(after)),
);
