import { parentPort, workerData } from "node:worker_threads";
import type { WebpackLookup } from "./lookup.ts";
import { resolveWebpackImport } from "./resolveImport.ts";

const { root, path, request }: WebpackLookup = workerData;
parentPort?.postMessage(resolveWebpackImport(root, path, request));
