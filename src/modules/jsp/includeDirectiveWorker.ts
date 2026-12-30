import { parentPort, workerData } from "node:worker_threads";
import { jspIncludeAt } from "./includeDirective.ts";

const { path, source, cursor, descriptor } = workerData as {
  path: string;
  source: string;
  cursor: number;
  descriptor?: string;
};
if (!parentPort) throw Error("JSP の構文は Worker で調べてください。");
parentPort.postMessage(jspIncludeAt(path, source, cursor, descriptor));
