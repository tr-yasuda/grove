import { parentPort, workerData } from "node:worker_threads";
import { inspectDependencyType } from "./dependencyTypes.ts";
import type { DependencyTypeLookup } from "./dependencyTypeLookup.ts";

const { root, path, request }: DependencyTypeLookup = workerData;
parentPort?.postMessage(inspectDependencyType(root, path, request));
